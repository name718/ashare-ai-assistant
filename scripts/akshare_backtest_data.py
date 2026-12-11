"""Fetch and cache 2-3 years of CSI 300 & mainboard qfq daily bars for offline backtesting."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from datetime import date, timedelta
import json
import math
import os
from pathlib import Path
import re
import sys
import time

import akshare as ak


def load_cache(path: Path, ttl_seconds: int = 86400):
    if path.exists() and (time.time() - path.stat().st_mtime) < ttl_seconds:
        try:
            return json.loads(path.read_text("utf-8"))
        except Exception:
            return None
    return None


def save_cache(path: Path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, allow_nan=False), "utf-8")


def fetch_index(start: str, end: str, cache_dir: Path):
    cache_file = cache_dir / f"index_sh000300_{start}_{end}.json"
    hit = load_cache(cache_file)
    if hit is not None:
        return hit
    frame = ak.index_zh_daily_tx(symbol="sh000300", start_date=start, end_date=end)
    frame = frame.sort_values("date").drop_duplicates("date")
    rows = []
    for row in frame.itertuples(index=False):
        close = float(row.close)
        if math.isfinite(close) and close > 0:
            rows.append({"day": str(row.date)[:10], "close": close})
    save_cache(cache_file, rows)
    return rows


def fetch_stock(code: str, start: str, end: str, cache_dir: Path):
    cache_file = cache_dir / f"stock_{code}_{start}_{end}.json"
    hit = load_cache(cache_file)
    if hit is not None:
        return code, hit
    symbol = ("sh" if code.startswith("6") else "sz") + code
    try:
        frame = ak.stock_zh_a_hist_tx(
            symbol=symbol, start_date=start, end_date=end, adjust="qfq"
        )
        rows = []
        for row in frame.itertuples(index=False):
            day = str(row.date)[:10]
            vals = [float(x) for x in (row.open, row.high, row.low, row.close, row.volume)]
            if not all(math.isfinite(x) and x > 0 for x in vals):
                continue
            bar = dict(zip(("o", "h", "l", "c", "v"), vals))
            bar["day"] = day
            bar["t"] = day + " 15:00:00"
            if math.isfinite(row.amount) and row.amount > 0:
                bar["amount"] = float(row.amount)
            rows.append(bar)
        save_cache(cache_file, rows)
        return code, rows
    except Exception:
        return code, []


if __name__ == "__main__":
    days = int(sys.argv[1])
    codes = list(dict.fromkeys(sys.argv[2:]))
    if days < 60 or days > 2000 or not codes or not all(re.fullmatch(r"(?:60[0135]|00[0-3])\d{3}", c) for c in codes):
        sys.exit(2)
    end_d = date.today()
    start_d = end_d - timedelta(days=days)
    start_s, end_s = start_d.strftime("%Y%m%d"), end_d.strftime("%Y%m%d")
    data_dir = Path(os.environ.get("ASHARE_DATA_DIR", ".data")) / "backtest-cache"
    with redirect_stdout(sys.stderr):
        idx = fetch_index(start_s, end_s, data_dir)
        with ThreadPoolExecutor(max_workers=4) as pool:
            pairs = list(pool.map(lambda c: fetch_stock(c, start_s, end_s, data_dir), codes))
    result = {"index": idx, "stocks": {k: v for k, v in pairs if v}}
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
