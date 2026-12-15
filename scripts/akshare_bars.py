"""Fetch a single mainland stock's unadjusted five-minute bars using AKShare."""
from contextlib import redirect_stdout
from datetime import date, timedelta
import json
import math
import re
import sys

from quote_sources import daily_pair, delayed_bar, five_minutes, spot as fetch_spot_1m


def fetch(code, with_spot=False):
    if not re.fullmatch(r"(60[0135]|00[0-3])\d{3}", code):
        raise ValueError("invalid mainland symbol")
    frame, provider = five_minutes(code)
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
    out["delayed"] = delayed_bar(records[-1])
    return out


def fetch_daily(code, through, first_day=None, expected=None, as_of=None):
    if not re.fullmatch(r"(60[0135]|00[0-3])\d{3}", code):
        raise ValueError("invalid mainland symbol")
    end = date.fromisoformat(through)
    start = (min(end, date.fromisoformat(first_day)) if first_day else end) - timedelta(days=180)
    return daily_pair(code, start, end, expected or through, not as_of or as_of == through)


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        result = fetch_daily(sys.argv[1], sys.argv[3], *sys.argv[4:]) if len(sys.argv) >= 4 and sys.argv[2] == "--daily" else fetch(sys.argv[1], "--spot" in sys.argv[2:])
    print(json.dumps(result, ensure_ascii=False, allow_nan=False))
