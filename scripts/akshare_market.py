"""Rank AKShare's exchange-wide stock snapshot before requesting individual histories."""
from datetime import datetime, timedelta
import json
import math
import re
import sys
from contextlib import redirect_stdout
import akshare as ak


def shortlist(ceiling):
    frame = ak.stock_zh_a_spot_tx()
    if len(frame) < 1000:
        raise ValueError("全市场快照不完整")
    rows = []
    main = 0
    for item in frame.to_dict(orient="records"):
        code = str(item["code"]).lower()
        if not re.fullmatch(r"(sh60[0135]|sz00[0-3])\d{3}", code):
            continue
        main += 1
        name = str(item["name"])
        if re.search(r"ST|退|^[NC]", name, re.I) or str(item.get("state", "")) not in ("", "0"):
            continue
        try:
            price, change, five, twenty, amount = [float(item[k]) for k in ("zxj","zdf","zdf_d5","zdf_d20","turnover")]
        except (TypeError, ValueError):
            continue
        if not all(math.isfinite(x) for x in (price,change,five,twenty,amount)):
            continue
        if price <= 0 or price*100*1.001+5 > ceiling or not (0 < change < 7 and 0 < five < 18 and twenty > 0 and amount > 0):
            continue
        rows.append(dict(code=code[2:], name=name, price=price, change=change, five=five, twenty=twenty, amount=amount))
    # Score by percentile ranks to avoid mixing amounts and percentages.
    for key,weight in [("amount",0.5),("five",0.3),("twenty",0.2)]:
        for rank,row in enumerate(sorted(rows,key=lambda r:r[key])):
            row["score"] = row.get("score",0) + weight * rank / max(1,len(rows)-1)
    return {"scanned":len(frame),"mainboard":main,"eligible":len(rows),"shortlist":sorted(rows,key=lambda r:(-r["score"],r["code"]))[:12]}


def index_trend():
    start = (datetime.now() - timedelta(days=110)).strftime("%Y%m%d")
    frame = ak.index_zh_daily_tx(symbol="sh000300", start_date=start)
    frame = frame.sort_values("date").drop_duplicates("date")
    closes = frame["close"].astype(float)
    average = closes.rolling(20).mean()
    return [
        {"day": str(frame.iloc[i]["date"])[:10], "close": float(closes.iloc[i]), "ma": float(average.iloc[i])}
        for i in range(19, len(frame))
        if closes.iloc[i] > 0 and average.iloc[i] > 0
    ]


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        result = index_trend() if sys.argv[1] == "index" else shortlist(float(sys.argv[1]))
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))
