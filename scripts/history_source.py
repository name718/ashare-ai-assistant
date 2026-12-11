"""Use one complete provider per backtest series. Isolate BaoStock's global socket."""
from contextlib import redirect_stdout
from datetime import datetime
import json
import math
import subprocess
import sys

import akshare as ak
import pandas as pd


def _bao(symbol, start, end, adjusted):
    import baostock as bs
    if bs.login().error_code != "0":
        raise RuntimeError("BaoStock login failed")
    try:
        fields = "date,open,high,low,close,volume,amount"
        result = bs.query_history_k_data_plus(
            symbol[:2] + "." + symbol[2:], fields,
            start_date=datetime.strptime(start, "%Y%m%d").date().isoformat(),
            end_date=datetime.strptime(end, "%Y%m%d").date().isoformat(),
            frequency="d", adjustflag="2" if adjusted else "3",
        )
        rows = []
        while result.error_code == "0" and result.next():
            row = result.get_row_data()
            if not all(row[1:]):
                continue
            values = [float(x) for x in row[1:]]
            if all(math.isfinite(v) and v > 0 for v in values):
                rows.append(dict(zip(fields.split(","), [row[0], *values])))
        if result.error_code != "0" or not rows:
            raise ValueError("BaoStock daily data unavailable")
        return rows
    finally:
        bs.logout()


def fallback(symbol, start, end, adjusted):
    data = subprocess.check_output(
        [sys.executable, __file__, symbol, start, end, str(int(adjusted))],
        timeout=35, stderr=subprocess.DEVNULL, text=True)
    return pd.DataFrame(json.loads(data))


def history(symbol, start, end, *, index=False, pair=False):
    def load(backup):
        if index:
            frames = [fallback(symbol, start, end, False) if backup else
                      ak.index_zh_daily_tx(symbol=symbol, start_date=start, end_date=end)]
        else:
            frames = [fallback(symbol, start, end, flag) if backup else
                      ak.stock_zh_a_hist_tx(symbol=symbol, start_date=start, end_date=end,
                                           adjust="qfq" if flag else "")
                      for flag in ([False, True] if pair else [True])]
        if any(frame.empty for frame in frames):
            raise ValueError("empty history")
        if pair and set(map(str, frames[0].date)) != set(map(str, frames[1].date)):
            raise ValueError("incomplete adjustment series")
        return frames
    try:
        return load(False)
    except Exception:
        return load(True)


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        rows = _bao(*sys.argv[1:4], sys.argv[4] == "1")
    print(json.dumps(rows, allow_nan=False))
