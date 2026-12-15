"""Run .venv-akshare/bin/python tests/test_quote_failover.py. No network."""
import sys
import unittest
from datetime import datetime
from pathlib import Path
from unittest.mock import patch

import pandas as pd

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import akshare_bars
import quote_sources as quotes


def bar(hm, **updates):
    return dict({"day": "2026-12-11 " + hm + ":00", "open": 5, "close": 5.1,
                 "high": 5.2, "low": 4.9, "volume": 12, "amount": 6000}, **updates)


def em(*rows):
    return pd.DataFrame(rows).rename(columns={v: k for k, v in quotes.EM_COLUMNS.items()})


class Failover(unittest.TestCase):
    def setUp(self):
        self.now = self.enterContext(patch.object(quotes, "market_time",
            return_value=datetime(2026, 12, 11, 10, 50, 2)))
        self.sina = self.enterContext(patch.object(quotes.ak, "stock_zh_a_hist_min_sina"))
        self.em = self.enterContext(patch.object(quotes.ak, "stock_zh_a_hist_min_em"))

    def test_bad_latest_price_time_or_volume_switches_sources(self):
        for row in [bar("10:50", high=5), bar("10:50", open="x"),
                    bar("10:50", volume=-1), bar("10:50", volume=0),
                    bar("10:50", volume=float("inf")), bar("10:55")]:
            with self.subTest(row=row):
                self.sina.return_value = pd.DataFrame([bar("10:45"), row])
                self.em.return_value = em(bar("10:50"))
                result = akshare_bars.fetch("601000")
                self.assertEqual(result["provider"], "东方财富")
                self.assertFalse(result["delayed"])
                self.assertEqual(result["bars"][-1]["v"], 1200)

    def test_valid_primary_no_backup_no_volume_conversion(self):
        self.sina.return_value = pd.DataFrame([bar("10:50")])
        result = akshare_bars.fetch("601000")
        self.assertEqual(result["provider"], "新浪财经")
        self.assertEqual(result["bars"][-1]["v"], 12)
        self.em.assert_not_called()

    def test_partial_and_lunch_buckets_never_mixed(self):
        self.now.return_value = datetime(2026, 12, 11, 13, 9, 59)
        self.sina.side_effect = TimeoutError
        self.em.side_effect = [em(bar("11:30"), bar("12:00"), bar("13:00")),
                               em(bar("13:00"), bar("13:01", open=4.96),
                                  bar("13:02", high=5.4), bar("13:03", low=4.8),
                                  bar("13:04"), bar("13:04"), bar("13:05", close=5.16),
                                  bar("13:06"), bar("13:07"), bar("13:08"),
                                  bar("13:09"), bar("13:10"))]
        result = akshare_bars.fetch("601000")
        self.assertEqual(result["provider"], "东方财富分时合成")
        self.assertFalse(result["delayed"])
        self.assertEqual(result["bars"], [
            dict(t="2026-12-11 13:05:00", o=4.96, h=5.4, l=4.8, c=5.16, v=6000, amount=30000)])
        self.assertEqual([c.kwargs["period"] for c in self.em.call_args_list], ["5", "1"])

    def test_stale_after_crossing_boundary_even_if_age_under_six_minutes(self):
        self.sina.return_value = pd.DataFrame([bar("10:40")])
        self.em.side_effect = [em(bar("10:45")),
                               em(bar("10:46"), bar("10:47"), bar("10:48"),
                                  bar("10:48"), bar("10:50"))]
        result = akshare_bars.fetch("601000")
        self.assertTrue(result["delayed"])
        self.assertEqual(result["bars"][-1]["t"], "2026-12-11 10:45:00")

    def test_no_source_does_not_manufacture_a_candle(self):
        self.sina.side_effect = TimeoutError
        self.em.side_effect = [em(bar("09:30")), em(bar("10:50"))]
        with self.assertRaises(ValueError):
            akshare_bars.fetch("601000")


if __name__ == "__main__":
    unittest.main()
