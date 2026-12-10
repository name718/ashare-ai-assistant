"""Offline, next-open replay of the daily breakout rules. Python stdlib only."""
import argparse
import json
from collections import deque
from math import floor
from pathlib import Path
from statistics import mean

CAPITAL = 10_000
TRANCHE = 2_000
SLIP = 0.01


def read(path):
    return json.loads(path.read_text())


def fee(value, sell=False):
    return round(max(5, value * 0.00025) + value * 0.00001 + (value * 0.0005 if sell else 0), 2)


def indicators(rows):
    closes, ranges = deque(maxlen=20), deque(maxlen=14)
    last = atr = None
    data = {}
    for r in sorted(rows, key=lambda r: r['date']):
        if min(r['ac'], r['al'], r['ah'], r['close'], r['volume']) <= 0:
            continue
        prev = last['ac'] if last else r['ac']
        ranges.append(max(r['ah'] - r['al'], abs(r['ah'] - prev), abs(r['al'] - prev)))
        closes.append(r['ac'])
        if len(ranges) == 14:
            atr = mean(ranges) if atr is None else (13 * atr + ranges[-1]) / 14
        r['atr'] = atr
        r['signal'] = bool(last and len(closes) == 20 and atr and r['ac'] > mean(closes)
                           and r['amount'] and r['amount'] > 1e8 and r['ac'] > last['ah'])
        data[r['date']] = r
        last = r
    return data


def simulate(directory):
    manifest = read(directory / 'universe.json')
    stocks = {code: indicators(read(directory / (code + '.json'))) for code in manifest['codes']}
    index = sorted(read(directory / 'index.json'), key=lambda r: r['date'])
    cash, positions, orders, trades, curve = CAPITAL, {}, [], [], []
    previous = CAPITAL
    for i, bar in enumerate(index):
        day = bar['date']
        if not manifest['spec']['start'] <= day <= manifest['spec']['end']:
            continue
        history = [r['close'] for r in index[max(i - 60, 0):i]]
        if len(history) < 60:
            raise ValueError('index warmup too short')
        ratio = history[-1] / mean(history)
        regime = '牛市' if ratio > 1.03 else '熊市' if ratio < 0.97 else '震荡市'
        # Stops confirmed by a prior close stay pending through suspensions/locked sessions.
        for code, p in list(positions.items()):
            r = stocks[code].get(day)
            if not r:
                continue
            if p['sell'] and r['high'] > r['low']:
                price = round(max(r['low'], r['open'] - SLIP), 2)
                gross = price * p['qty']
                proceeds = gross - fee(gross, True)
                cash += proceeds
                trades.append(dict(code=code, entry=p['entry'], exit=day, shares=p['qty'],
                                   buy=p['price'], sell=price, net=round(proceeds-p['debit'], 2), regime=regime))
                del positions[code]
        for code, signal in orders:
            if len(positions) >= 5:
                break
            r = stocks[code].get(day)
            if not r or code in positions or r['high'] == r['low']:
                continue
            price = round(min(r['high'], r['open'] + SLIP), 2)
            qty = floor(min(cash, TRANCHE) / price / 100) * 100
            while qty and qty * price + fee(qty * price) > min(cash, TRANCHE):
                qty -= 100
            if not qty:
                continue
            debit = qty * price + fee(qty * price)
            cash -= debit
            # Convert the prior adjusted ATR to signal-date raw units. Do not use
            # the entry day's closing information to choose the entry or size.
            stop = price * signal['ac'] / signal['close'] - 2 * signal['atr']
            positions[code] = dict(qty=qty, debit=debit, entry=day, price=price, mark=price, stop=stop, sell=False)
            break
        for code, p in positions.items():
            r = stocks[code].get(day)
            if r:
                p['mark'] = r['close']
                if r['ac'] <= p['stop']:
                    p['sell'] = True
                if r['atr']:
                    p['stop'] = max(p['stop'], r['ac'] - 2 * r['atr'])
        nav = cash + sum(p['qty'] * p['mark'] for p in positions.values())
        assert cash >= -0.001 and len(positions) <= 5
        curve.append(dict(day=day, nav=round(nav, 2), ret=nav/previous-1, benchmark=bar['close']/history[-1]-1, regime=regime))
        previous = nav
        orders = []
        if bar['close'] > mean(history[-19:] + [bar['close']]):
            orders = [(c, rows[day]) for c, rows in stocks.items() if day in rows and rows[day]['signal'] and c not in positions]
            # Commit to one affordable candidate at the close. A locked market or
            # a gap at the next open cannot retrospectively promote a runner-up.
            orders = [(code, row) for code, row in orders
                      if 100 * row['close'] + fee(100 * row['close']) <= TRANCHE]
            orders.sort(key=lambda item: (-item[1]['amount'], item[0]))
            orders = orders[:1]
    if not curve:
        raise ValueError('no trading days')
    return manifest, curve, trades, positions


def stats(curve, trades):
    nav = peak = bench = 1
    dd = 0
    for d in curve:
        nav *= 1 + d['ret']
        bench *= 1 + d['benchmark']
        peak = max(peak, nav)
        dd = max(dd, 1-nav/peak)
    lost = streak = 0
    for t in trades:
        lost = lost + 1 if t['net'] < 0 else 0
        streak = max(streak, lost)
    wins = [t['net'] for t in trades if t['net'] > 0]
    losses = [-t['net'] for t in trades if t['net'] < 0]
    n = len(curve)
    return [str(n), format(nav**(252/n)-1,'.2%') if n else '—',format(bench**(252/n)-1,'.2%') if n else '—',
            format(dd,'.2%') if n else '—',str(len(trades)),str(streak),format(len(wins)/len(trades),'.1%') if trades else '—',
            format(mean(wins)/mean(losses),'.2f') if wins and losses else '—']


def main():
    p = argparse.ArgumentParser()
    p.add_argument('directory',type=Path)
    p.add_argument('--output',type=Path,required=True)
    a = p.parse_args()
    m, curve, trades, positions = simulate(a.directory)
    rows = []
    for reg in ['全期','牛市','熊市','震荡市']:
        vals = stats([d for d in curve if reg=='全期' or d['regime']==reg],
                     [t for t in trades if reg=='全期' or t['regime']==reg])
        rows.append('| '+' | '.join([reg]+vals)+' |')
    report = f"""# 沪深主板日线突破回测

{curve[0]['day']} 至 {curve[-1]['day']}。从 {m['snapshot']} 在市的 {m['listed']} 只主板股票中按代码固定哈希抽样 {len(m['codes'])} 只。初始 10,000 元，期末按收盘价计 {curve[-1]['nav']:,.2f} 元，含 {len(positions)} 笔未平仓。

| 市场环境 | 交易日 | 策略年化 | 沪深300年化 | 最大回撤 | 平仓笔数 | 最长连亏 | 净胜率 | 平均盈利/平均亏损 |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
""" + '\n'.join(rows) + """

每日收盘后，沪深300与个股均高于各自MA20、个股成交额大于1亿元、前复权收盘突破前一根日线最高价才入选。收盘时从一手含费可负担的股票中选成交额最高的一只，次个指数交易日开盘尝试，未成交的买单当日作废。每次最多2,000元含费，每天至多买一只，最多持有五只，100股取整。以入场价减两倍Wilder ATR14建立保护线，收盘确认后逐日上移，跌破或触及既有线则最早次日开盘退出。卖出优先，停牌及一字价格日不成交。

成交按不复权开盘价加减一分钱滑点并限定在当日价格范围，双边佣金万2.5、每笔最低5元，双边过户费十万分之一，卖出印花税万5。未平仓按市值计入净值，仅平仓计入胜率。沪深300用同期价格指数。年化按252个交易日。每日按前一收盘相对60日均线超过±3%划分环境。分环境的收益和回撤按相应日期拼接，交易指标按退出日归类。

这是硬规则的日线代理。未模拟盘中五分钟确认、AI新闻复核、真实排队、历史ST和退市股，也未单列现金分红及送转股份。当前名单抽样存在幸存者偏差。分环境的交易可能较少，本次结果不代表实盘胜率或未来收益。
"""
    a.output.parent.mkdir(parents=True,exist_ok=True)
    a.output.write_text(report)
    a.output.with_suffix('.json').write_text(json.dumps(dict(curve=curve,trades=trades),ensure_ascii=False))
    print(report)

if __name__=='__main__':
    main()
