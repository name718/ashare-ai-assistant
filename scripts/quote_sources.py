"""Public quote adapters. Never combine different adjustment series."""
from contextlib import contextmanager
from datetime import datetime, timedelta, timezone
import math
import signal
import threading

import akshare as ak
import requests

CN = timezone(timedelta(hours=8))
DAILY = {"tx": "腾讯日线", "sina": "新浪日线", "em": "东方财富日线"}
EM_COLUMNS = {"日期": "date", "时间": "day", "开盘": "open", "收盘": "close",
              "最高": "high", "最低": "low", "成交量": "volume", "成交额": "amount"}


@contextmanager
def deadline(seconds):
    # 各源独立限时，避免首个请求耗尽 Node 子进程的总超时。
    if not hasattr(signal, "setitimer") or threading.current_thread() is not threading.main_thread():
        yield
        return

    def timeout(*_):
        raise TimeoutError("quote source timeout")

    previous = signal.signal(signal.SIGALRM, timeout)
    signal.setitimer(signal.ITIMER_REAL, seconds)
    try:
        yield
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
        signal.signal(signal.SIGALRM, previous)


def market_time():
    return datetime.now(CN).replace(tzinfo=None)


def expected_bar(now, period):
    if now.weekday() > 4 or now.hour * 60 + now.minute < 570 + period:
        return None
    minutes = min(900, now.hour * 60 + now.minute)
    if 690 < minutes < 780 + period:
        minutes = 690
    return now.replace(hour=0, minute=0, second=0, microsecond=0) + timedelta(minutes=minutes // period * period)


def spot(code):
    symbol = ("sh" if code.startswith("6") else "sz") + code
    now = market_time()
    minute = now.hour * 60 + now.minute
    if not (570 <= minute <= 690 or 780 <= minute < 900):
        return None
    latest = None
    for source in ("sina", "tx"):
        try:
            with deadline(4):
                if source == "sina":
                    row = ak.stock_zh_a_hist_min_sina(symbol=symbol, period="1", adjust="").iloc[-1]
                    stamp, price = datetime.fromisoformat(str(row["day"])), float(row["close"])
                else:
                    res = requests.get("https://qt.gtimg.cn/q=" + symbol, timeout=3)
                    res.raise_for_status()
                    fields = res.content.decode("gb18030").split("~")
                    if fields[2] != code:
                        continue
                    stamp = datetime.strptime(fields[30], "%Y%m%d%H%M%S")
                    price = float(fields[3])
                if not math.isfinite(price) or price <= 0 or stamp > market_time() or stamp.date() != now.date():
                    continue
                if latest is None or stamp > latest[0]:
                    latest = stamp, {"price": price, "t": str(stamp), "provider": DAILY[source][:-2]}
                if (now - stamp).total_seconds() < 90:
                    break
        except Exception:
            continue
    return latest[1] if latest else None


def five_minutes(code):
    symbol = ("sh" if code.startswith("6") else "sz") + code
    best = None
    now = market_time()
    target = expected_bar(now, 5)
    for source in ("sina", "em"):
        try:
            with deadline(10):
                if source == "sina":
                    frame = ak.stock_zh_a_hist_min_sina(symbol=symbol, period="5", adjust="")
                else:
                    frame = ak.stock_zh_a_hist_min_em(symbol=code, period="5", adjust="").rename(columns=EM_COLUMNS)
                frame = frame.dropna(subset=["day", "open", "close", "high", "low", "volume"]).copy()
                frame["day"] = frame["day"].astype(str)
                frame = frame.loc[frame.day <= str(now)].sort_values("day").drop_duplicates("day")
                frame = frame[frame.day.str.match(r".*:(?:[0-5][05]):00$")]
                if source == "em":
                    frame["volume"] = frame["volume"].astype(float) * 100
                stamp = datetime.fromisoformat(frame.iloc[-1]["day"])
                if best is None or stamp > best[0]:
                    best = stamp, frame, "新浪财经" if source == "sina" else "东方财富"
                if target is None or stamp >= target:
                    break
        except Exception:
            continue
    if not best:
        raise ValueError("未取得有效五分钟行情")
    return best[1:]


def stock_rows(source, code, start, end, adjust):
    symbol = ("sh" if code.startswith("6") else "sz") + code
    fetch = getattr(ak, "stock_zh_a_hist_" + source)
    frame = fetch(symbol=code if source == "em" else symbol,
                  start_date=start.strftime("%Y%m%d"), end_date=end.strftime("%Y%m%d"),
                  adjust=adjust).rename(columns=EM_COLUMNS)
    records = {}
    for row in frame.itertuples(index=False):
        day = str(row.date)[:10]
        if not start.isoformat() <= day <= end.isoformat():
            continue
        values = [float(x) for x in (row.open, row.high, row.low, row.close, row.volume)]
        o, h, l, c, v = values
        if not all(math.isfinite(x) and x > 0 for x in values) or h < max(o, c) or l > min(o, c):
            continue
        bar = {"t": day + " 15:00:00", "o": o, "h": h, "l": l, "c": c,
               "v": v * (100 if source == "em" else 1)}
        amount = float(getattr(row, "amount", 0) or 0)
        if math.isfinite(amount) and amount > 0:
            bar["amount"] = amount
        records[day] = bar
    return [records[d] for d in sorted(records)]


def daily_pair(code, start, end, expected, closed):
    best = None
    for source, label in DAILY.items():
        try:
            with deadline(9):
                raw = stock_rows(source, code, start, end, "")
                if not raw:
                    continue
                day = raw[-1]["t"][:10]
                if best and day < best[0][0]:
                    continue
                adjusted = stock_rows(source, code, start, end, "qfq")
                if not adjusted or adjusted[-1]["t"] != raw[-1]["t"]:
                    continue
                if closed and day == expected and abs(raw[-1]["c"] - adjusted[-1]["c"]) >= 0.005:
                    continue
                sample = [b["t"] for b in raw[-21:]] == [b["t"] for b in adjusted[-21:]] and len(raw) >= 21
                key = (day, sample, "amount" in raw[-1])
                if not best or key > best[0]:
                    best = key, {"raw": raw, "adjusted": adjusted, "source": label}
                if day == expected and sample and key[2]:
                    break
        except Exception:
            continue
    if not best:
        raise ValueError("没有对齐的不复权与前复权日线")
    return best[1]


def index_frame(start, expected):
    best = None
    for source, label in DAILY.items():
        try:
            with deadline(8):
                fetch = getattr(ak, "index_zh_daily_" + source)
                kwargs = {} if source == "sina" else {"start_date": start, "end_date": expected.replace("-", "")}
                frame = fetch(symbol="sh000300", **kwargs).copy()
                frame["date"] = frame.date.astype(str).str.slice(0, 10)
                frame = frame[(frame.date <= expected) & (frame.date >= datetime.strptime(start,"%Y%m%d").date().isoformat())]
                frame = frame.sort_values("date").drop_duplicates("date")
                if len(frame) < 21 or not all(math.isfinite(float(v)) and float(v) > 0 for v in frame.close):
                    continue
                day = frame.iloc[-1]["date"]
                if best is None or day > best[0]:
                    best = day, frame, label
                if day == expected:
                    break
        except Exception:
            continue
    if not best:
        raise ValueError("沪深300日线未就绪")
    return best[1:]
