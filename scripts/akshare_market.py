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
    main = advancers = decliners = 0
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
        if change > 0:
            advancers += 1
        elif change < 0:
            decliners += 1
        if price <= 0 or price*100*1.001+5 > ceiling or not (0 < change < 7 and 0 < five < 15 and twenty > 0 and amount > 0):
            continue
        steadiness = twenty - abs(five - twenty / 4.0)
        rows.append(dict(code=code[2:], name=name, price=price, change=change, five=five, twenty=twenty, amount=amount, steadiness=steadiness))
    # Score by percentile ranks favoring liquidity, 20-day trend, and steady non-spike momentum.
    for key,weight in [("amount",0.45),("twenty",0.35),("steadiness",0.20)]:
        for rank,row in enumerate(sorted(rows,key=lambda r:r[key])):
            row["score"] = row.get("score",0) + weight * rank / max(1,len(rows)-1)
    breadth = {"advancers": advancers, "decliners": decliners, "ratio": round(advancers / max(1, advancers + decliners), 4)}
    shortlist_rows = [
        {k: r[k] for k in ("code", "name", "price", "change", "five", "twenty", "score")}
        for r in sorted(rows, key=lambda r: (-r["score"], r["code"]))[:12]
    ]
    return {"scanned":len(frame),"mainboard":main,"eligible":len(rows),"breadth":breadth,"shortlist":shortlist_rows}


def index_trend():
    start = (datetime.now() - timedelta(days=110)).strftime("%Y%m%d")
    frame = ak.index_zh_daily_tx(symbol="sh000300", start_date=start)
    frame = frame.sort_values("date").drop_duplicates("date")
    closes = frame["close"].astype(float)
    average = closes.rolling(20).mean()
    rows = []
    for i in range(19, len(frame)):
        if not (closes.iloc[i] > 0 and average.iloc[i] > 0):
            continue
        mom20 = float(closes.iloc[i] / closes.iloc[i - 20] - 1) if i >= 20 and closes.iloc[i - 20] > 0 else None
        row = {"day": str(frame.iloc[i]["date"])[:10], "close": float(closes.iloc[i]), "ma": float(average.iloc[i])}
        if mom20 is not None and math.isfinite(mom20):
            row["mom20"] = round(mom20, 6)
        rows.append(row)
    return rows


if __name__ == "__main__":
    with redirect_stdout(sys.stderr):
        result = index_trend() if sys.argv[1] == "index" else shortlist(float(sys.argv[1]))
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))
