"""Fetch a single mainland stock's unadjusted five-minute bars using AKShare."""
from contextlib import redirect_stdout
from datetime import date, timedelta
import json
import math
import re
import sys

import akshare as ak


def fetch_spot_1m(code):
    symbol = ("sh" if code.startswith("6") else "sz") + code
    try:
        frame = ak.stock_zh_a_hist_min_sina(symbol=symbol, period="1", adjust="")
        if frame is None or frame.empty:
            return None
        row = frame.dropna(subset=["close"]).iloc[-1]
        price = float(row["close"])
        t = str(row["day"])
        if math.isfinite(price) and price > 0 and len(t) >= 16:
            return {"t": t, "price": price}
    except Exception:
        return None
    return None


def fetch(code, with_spot=False):
    if not re.fullmatch(r"(60[0135]|00[0-3])\d{3}", code):
        raise ValueError("invalid mainland symbol")
    symbol = ("sh" if code.startswith("6") else "sz") + code
    try:
        frame = ak.stock_zh_a_hist_min_sina(symbol=symbol, period="5", adjust="")
        if frame is None or frame.empty:
            raise ValueError("empty Sina response")
        provider = "新浪财经"
    except Exception:
        frame = ak.stock_zh_a_hist_min_em(symbol=code, period="5", adjust="")
        frame = frame.rename(columns={"时间": "day", "开盘": "open", "最高": "high",
                                      "最低": "low", "收盘": "close", "成交量": "volume", "成交额": "amount"})
        provider = "东方财富"
    columns = {"day": "t", "open": "o", "high": "h", "low": "l",
               "close": "c", "volume": "v"}
    if "amount" in frame.columns:
        columns["amount"] = "amount"
    bars = frame.loc[:, list(columns)].dropna(subset=["open","high","low","close","volume"]).tail(1970).rename(columns=columns).copy()
    bars["t"] = bars["t"].astype(str)
    for name in ["o", "h", "l", "c", "v"]:
        bars[name] = bars[name].astype(float)
    records = bars.to_dict(orient="records")
    for row in records:
        if "amount" in row:
            try:
                amount = float(row["amount"])
                row["amount"] = amount if math.isfinite(amount) and amount >= 0 else None
            except (TypeError, ValueError):
                row["amount"] = None
    out = {"provider": provider, "bars": records}
    if with_spot:
        spot = fetch_spot_1m(code)
        if spot:
            out["spot"] = spot
    return out


def fetch_daily(code, through, first_day=None):
    if not re.fullmatch(r"(60[0135]|00[0-3])\d{3}", code):
        raise ValueError("invalid mainland symbol")
    end = date.fromisoformat(through)
    start = (min(end, date.fromisoformat(first_day)) if first_day else end) - timedelta(days=180)
    raw = daily_rows(code, start, end, "")
    try:
        adjusted = daily_rows(code, start, end, "qfq")
    except Exception:
        adjusted = []
    return {"raw": raw, "adjusted": adjusted}


def daily_rows(code, start, end, adjust):
    frame = ak.stock_zh_a_hist_tx(
        symbol=("sh" if code.startswith("6") else "sz") + code,
        start_date=start.strftime("%Y%m%d"), end_date=end.strftime("%Y%m%d"), adjust=adjust,
    )
    records = []
    for row in frame.itertuples(index=False):
        day = str(row.date)[:10]
        values = [float(x) for x in (row.open, row.high, row.low, row.close, row.volume)]
        if day > end.isoformat() or not all(math.isfinite(x) and x > 0 for x in values):
            continue
        bar = dict(zip(("o", "h", "l", "c", "v"), values))
        bar["t"] = day + " 15:00:00"
        if math.isfinite(row.amount) and row.amount > 0:
            bar["amount"] = float(row.amount)
        records.append(bar)
    return records


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        result = fetch_daily(sys.argv[1], sys.argv[3], *sys.argv[4:]) if len(sys.argv) >= 4 and sys.argv[2] == "--daily" else fetch(sys.argv[1], "--spot" in sys.argv[2:])
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
