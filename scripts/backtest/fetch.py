"""Fetch reproducible AKShare inputs. The simulator itself never uses the network."""
import argparse
import hashlib
import json
import os
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import date, timedelta
from pathlib import Path
import akshare as ak
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from history_source import history

def save(path, obj):
    temp = path.with_suffix(".tmp")
    temp.write_text(json.dumps(obj, ensure_ascii=False,allow_nan=False))
    os.replace(temp,path)

def records(frame):
    return json.loads(frame.assign(date=frame.date.astype(str)).to_json(orient="records"))

def main():
    p=argparse.ArgumentParser()
    p.add_argument("directory",type=Path)
    p.add_argument("--start",default="2024-01-01")
    p.add_argument("--end",default=date.today().isoformat())
    p.add_argument("--per-exchange",type=int,default=60,help="0 selects every code in the snapshot")
    a=p.parse_args()
    a.directory.mkdir(parents=True,exist_ok=True)
    warm=(date.fromisoformat(a.start)-timedelta(days=180)).strftime("%Y%m%d")
    end=date.fromisoformat(a.end).strftime("%Y%m%d")
    manifest=a.directory/"universe.json"
    spec={"start":a.start,"end":a.end,"perExchange":a.per_exchange}
    if manifest.exists():
        data=json.loads(manifest.read_text())
        if data["spec"]!=spec: raise ValueError("use a new directory for a different universe or interval")
    else:
        frame=ak.stock_zh_a_spot_tx()
        codes={str(c).lower() for c in frame.code if re.fullmatch(r"(?:sh60[0135]|sz00[0-3])\d{3}",str(c).lower())}
        if len(codes)<1000: raise ValueError("incomplete market snapshot")
        sample=[]
        for market in ("sh","sz"):
            ordered=sorted((c for c in codes if c.startswith(market)),key=lambda c:hashlib.sha256(("desk-v1/"+c).encode()).digest())
            sample+=ordered[:a.per_exchange or None]
        data={"spec":spec,"snapshot":date.today().isoformat(),"listed":len(codes),"codes":sample}
        save(manifest,data)
    if not (a.directory/"index.json").exists():
        save(a.directory/"index.json",records(history("sh000300",warm,end,index=True)[0]))
    def stock(code):
        path=a.directory/(code+".json")
        if path.exists():return
        for attempt in range(2):
            try:
                raw_frame, adj_frame = history(code,warm,end,pair=True)
                raw=records(raw_frame)
                adj={b["date"]:b for b in records(adj_frame)}
                if not raw or any(b["date"] not in adj for b in raw): raise ValueError("missing adjusted dates")
                rows=[{**b,"ac":adj[b["date"]]["close"],"ah":adj[b["date"]]["high"],"al":adj[b["date"]]["low"]} for b in raw]
                save(path,rows)
                return
            except Exception as exc:
                if attempt:print(code,type(exc).__name__,file=sys.stderr)
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(stock,data["codes"]))
    print("已缓存",sum((a.directory/(c+".json")).exists() for c in data["codes"]),"计划",len(data["codes"]))
if __name__=="__main__":main()
