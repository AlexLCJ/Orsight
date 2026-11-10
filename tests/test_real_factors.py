import unittest
from backend.data.factors import calculate
from backend.data.workspace import WorkspaceError

class RealFactorTests(unittest.TestCase):
    def payload(self,values):
        return {'code':'600519','source':'test-fixture-only','adjustment':'qfq',
                'bars':[{'d':'2026-01-%02d'%(i+1),'c':v} for i,v in enumerate(values)]}
    def test_calculations_use_bar_values_and_keep_provenance(self):
        payload=self.payload(list(range(10,36)))
        first=calculate(payload,'600519')
        values={r['id']:r['value'] for r in first['results']}
        self.assertAlmostEqual(values['momentum5'],(35/30-1)*100,places=5)
        self.assertEqual(values['rsi14'],100)
        self.assertIsNone(first['performance'])
        self.assertEqual(first['asOf'],'2026-01-26')
        self.assertEqual(first['source'],'test-fixture-only')
        payload['bars'][-1]['c']=36
        self.assertNotEqual(calculate(payload,'600519')['snapshotHash'],first['snapshotHash'])
    def test_bias_uses_exactly_twenty_closes_while_returns_need_twenty_one(self):
        result = calculate(self.payload(list(range(10,30))), '600519')
        values = {r['id']:r['value'] for r in result['results']}
        self.assertAlmostEqual(values['bias20'], (29/19.5-1)*100, places=5)
        self.assertIsNone(values['momentum20'])
        self.assertIsNone(values['volatility20'])

    def test_insufficient_sample_is_missing_not_zero(self):
        result=calculate(self.payload([10,11]),'600519')
        self.assertTrue(all(r['value'] is None for r in result['results']))
    def test_missing_source_duplicate_dates_and_nan_rejected(self):
        payload=self.payload([10,11]);payload['source']=None
        with self.assertRaises(WorkspaceError):calculate(payload,'600519')
        payload=self.payload([10,float('nan')])
        with self.assertRaises(WorkspaceError):calculate(payload,'600519')
        payload=self.payload([10,11]);payload['bars'][1]['d']=payload['bars'][0]['d']
        with self.assertRaises(WorkspaceError):calculate(payload,'600519')
