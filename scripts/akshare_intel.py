"""Fetch public company evidence only; no portfolio or account fields leave this script."""
import json
import math
import re
import sys
from threading import Lock
from concurrent.futures import ThreadPoolExecutor
from contextlib import redirect_stdout
from datetime import datetime, timedelta
from html import unescape
from zoneinfo import ZoneInfo

import akshare as ak

profile_lock = Lock()
today = datetime.now(ZoneInfo('Asia/Shanghai')).date()
start = today - timedelta(days=13)


def stories(frame, title, when, link, source, code):
    result = []
    for row in frame.to_dict('records'):
        if '代码' in row and str(row['代码']).zfill(6) != code:
            continue
        day = str(row[when])[:10]
        url = str(row[link])
        if not (start.isoformat() <= day <= today.isoformat() and url.startswith(('https://','http://'))):
            continue
        clean = unescape(re.sub('<[^>]*>', '', str(row[title])))[:180]
        result.append(dict(day=day, source=source, title=clean, url=url))
    return sorted(result, key=lambda r:r['day'], reverse=True)


def numeric(v):
    try:
        n = float(v)
        return n if math.isfinite(n) else None
    except (TypeError, ValueError):
        return None


def fetch(code):
    ann = news = None
    try:
        frame = ak.stock_zh_a_disclosure_report_cninfo(symbol=code, start_date=start.strftime('%Y%m%d'),end_date=today.strftime('%Y%m%d'))
        ann = stories(frame,'公告标题','公告时间','公告链接','巨潮公告',code)
    except Exception:
        try:
            frame = ak.stock_individual_notice_report(symbol=code,start_date=start.isoformat(),end_date=today.isoformat())
            ann = stories(frame,'公告标题','公告日期','网址','东财公告',code)
        except Exception:
            pass
    try:
        news = stories(ak.stock_news_em(code),'新闻标题','发布时间','新闻链接','东财新闻',code)[:8]
    except Exception:
        pass
    info, val = {}, {}
    try:
        df = ak.stock_individual_info_em(code)
        info = dict(zip(df.item,df.value))
    except Exception:
        pass
    if not info.get('行业'):
        try:
            with profile_lock:
                info['行业'] = ak.stock_profile_cninfo(code).iloc[0]['所属行业']
        except Exception:
            pass
    try:
        df = ak.stock_individual_spot_xq(('SH' if code.startswith('6') else 'SZ')+code)
        val = dict(zip(df.item,df.value))
    except Exception:
        pass
    if numeric(val.get('市盈率(TTM)')) is None:
        try:
            hist = ak.stock_value_em(code)
            row = hist.loc[(hist['数据日期'] <= today) & (hist['数据日期'] >= start)].iloc[-1]
            val.update({'市盈率(TTM)':row['PE(TTM)'],'市净率':row['市净率'],'资产净值/总市值':row['总市值']})
        except Exception:
            pass
    return dict(code=code, industry=info.get('行业') or None, cap=numeric(info.get('总市值') or val.get('资产净值/总市值')),
                pe=numeric(val.get('市盈率(TTM)')),pb=numeric(val.get('市净率')),ann=ann,news=news)


if __name__=='__main__':
    codes = list(dict.fromkeys(sys.argv[1:]))
    if not all(re.fullmatch(r'(?:60[0135]|00[0-3])\d{3}', c) for c in codes):
        sys.exit(2)
    with redirect_stdout(sys.stderr), ThreadPoolExecutor(max_workers=5) as pool:
        result = list(pool.map(fetch,codes))
    print(json.dumps(result,ensure_ascii=False,allow_nan=False))
