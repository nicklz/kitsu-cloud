import datetime as dt
import sys
import unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"collector"))
import collect
sys.path.insert(0,str(Path(__file__).resolve().parents[1]/"lambdas/report"))
import report

class Operations(unittest.TestCase):
    def test_quantities(self):
        self.assertEqual(collect.quantity("128974848n")*1000,collect.Decimal("128.974848"))
        self.assertEqual(collect.quantity("2Gi"),2147483648)
        self.assertEqual(collect.quantity("4"),4)
    def test_collector(self):
        node={"metadata":{"name":"private-host","uid":"abc"},"status":{"capacity":{"cpu":"4","memory":"8Gi"},"conditions":[{"type":"Ready","status":"True"}]}}
        pod={"spec":{"nodeName":"private-host"},"status":{"phase":"Running","containerStatuses":[{"restartCount":2}]}}
        snap=collect.build([node],[pod],[])
        self.assertNotIn("private-host",str(snap));self.assertEqual(snap["nodes"][0]["restarts"],2);self.assertIsNone(snap["nodes"][0]["cpuUsed"])
    def test_summary(self):
        day="2026-11-01";ts=int(dt.datetime.fromisoformat(day+"T00:00:00+00:00").timestamp())
        node={"ready":True,"cpuUsed":1,"cpuCapacity":4,"memoryUsed":None,"memoryCapacity":10}
        s=lambda at,n:{"taken":at,"nodes":[n]}
        rows=[s(ts,node),s(ts+20,node),s(ts+3600,dict(node,ready=False,cpuUsed=3,memoryUsed=7)),s(ts+86400,node)]
        out=report.summarize(day,rows);self.assertEqual(out["sampleCount"],3);self.assertEqual(out["coveredSlots"],2)
        self.assertEqual(out["missingSlots"],94);self.assertEqual(out["unreadySamples"],1)
        self.assertEqual(out["cpuPeak"],{"at":ts+3600,"percent":75.0});self.assertEqual(out["memoryPeak"]["percent"],70.0)
        empty=report.summarize(day,[]);self.assertEqual(empty["missingSlots"],96);self.assertIsNone(empty["cpuPeak"])
    def test_lambda_retries_keep_scheduled_date(self):
        from unittest.mock import Mock,patch
        fake=Mock();fake.client.return_value.get_parameter.return_value={"Parameter":{"Value":"x"}}
        calls=[]
        def stub(url,token,payload=None):
            calls.append((url,payload));return {"samples":[]} if payload is None else {"saved":True}
        with patch.dict(sys.modules,{"boto3":fake}),patch.dict(report.os.environ,{"STUDIO_URL":"https://studio.example","TOKEN_PARAMETER":"/test"}),patch.object(report,"call",stub):
            report.handler({"scheduledTime":"2026-11-27T00:10:00Z"},None)
        self.assertTrue(calls[0][0].endswith("day=2026-11-26"))
        self.assertEqual(calls[1][1]["missingSlots"],96)
if __name__=="__main__":unittest.main()

