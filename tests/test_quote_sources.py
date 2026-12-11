"""No network: run with .venv-akshare/bin/python tests/test_quote_sources.py."""
import sys
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import patch

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import scripts.quote_sources as q
import scripts.history_source as h


def candles(day):
    return pd.DataFrame({"date":pd.bdate_range(end=day, periods=28),
                         "open":5., "close":5., "low":4.9, "high":5.1, "volume":10., "amount":5000.})


class Sources(unittest.TestCase):
    def setUp(self):
        self.day = "2026-12-11"
        self.current = candles(self.day)
        self.old = candles("2026-12-10")

    def pair(self):
        return q.daily_pair("601000", date(2026,10,1), date(2026,12,11), self.day, True)

    def test_day_and_adjustment_alignment(self):
        with patch.object(q.ak, "stock_zh_a_hist_tx", side_effect=[self.current,self.old]), \
             patch.object(q.ak, "stock_zh_a_hist_sina", return_value=self.current), \
             patch.object(q.ak, "stock_zh_a_hist_em") as em:
            pair = self.pair()
            self.assertEqual(pair["source"],"新浪日线")
            self.assertEqual(pair["adjusted"][-1]["t"][:10],self.day)
            em.assert_not_called()

    def test_reject_bad_close_and_normalize_em(self):
        bad = self.current.copy()
        bad.loc[bad.index[-1],"close"]=5.02
        em = self.current.rename(columns={v:k for k,v in q.EM_COLUMNS.items()})
        with patch.object(q.ak, "stock_zh_a_hist_tx", side_effect=[self.current,bad]), \
             patch.object(q.ak, "stock_zh_a_hist_sina", side_effect=TimeoutError), \
             patch.object(q.ak, "stock_zh_a_hist_em", return_value=em):
            pair=self.pair()
            self.assertEqual(pair["source"],"东方财富日线")
            self.assertEqual(pair["raw"][-1]["v"],1000)
            self.assertEqual(pair["raw"][-1]["amount"],5000)

    def test_index_fallback_filters_future_and_old_rows(self):
        with patch.object(q.ak, "index_zh_daily_tx", return_value=self.old), \
             patch.object(q.ak, "index_zh_daily_sina", return_value=candles("2026-12-14")), \
             patch.object(q.ak, "index_zh_daily_em") as em:
            frame, src=q.index_frame("20260901", self.day)
            self.assertEqual(src,"新浪日线")
            self.assertEqual(frame.date.iloc[-1], self.day)
            em.assert_not_called()

    def test_stale_and_unclosed_bars(self):
        frame = self.current.tail(2).rename(columns={"date":"day"})
        frame["day"]=[self.day+" 10:40:00",self.day+" 10:55:00"]
        other=frame.copy()
        other["day"]=[self.day+" 10:45:00",self.day+" 10:50:00"]
        with patch.object(q,"market_time",return_value=datetime(2026,12,11,10,51)), \
             patch.object(q.ak,"stock_zh_a_hist_min_sina",return_value=frame), \
             patch.object(q.ak,"stock_zh_a_hist_min_em",return_value=other):
            bars,source=q.five_minutes("601000")
            self.assertEqual(source,"东方财富")
            self.assertEqual(bars.day.iloc[-1], self.day+" 10:50:00")

    def test_spot_fallback_and_after_hours(self):
        fields=[""]*31
        fields[2],fields[3],fields[30]="601000","5.07","20261211105056"
        with patch.object(q,"market_time",return_value=datetime(2026,12,11,10,51)) as clock, \
             patch.object(q.ak,"stock_zh_a_hist_min_sina",side_effect=TimeoutError), \
             patch.object(q.requests,"get") as tx:
            tx.return_value.content="~".join(fields).encode()
            self.assertEqual(q.spot("601000")["price"],5.07)
            clock.return_value=datetime(2026,12,11,16,0)
            self.assertIsNone(q.spot("601000"))
            tx.assert_called_once()

    def test_backtest_keeps_a_single_source(self):
        with patch.object(h.ak,"stock_zh_a_hist_tx",side_effect=[self.old,TimeoutError]), \
             patch.object(h,"fallback",return_value=self.current) as bao:
            raw,adj=h.history("sh601000","20261001","20261211",pair=True)
            self.assertIs(raw,self.current)
            self.assertIs(adj,self.current)
            self.assertEqual(bao.call_count,2)


if __name__=="__main__":
    unittest.main()
