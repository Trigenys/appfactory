import copy
import json
import unittest
from resource_api import handle_plan, MAX_BODY_BYTES

class ApiTest(unittest.TestCase):
    NOW=2000
    def fixture(self):
        sample=dict(observed_ms=1000,available_bytes=100,disk_free_bytes=100,memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=40,min_disk_bytes=50,max_age_seconds=2,max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        cap=dict(cap_minor=15,evidence_id="cap",observed_ms=1000,expires_ms=3000)
        def quote(node,cost):
            return dict(node_id=node,budget_id="budget",cost_minor=cost,evidence_id="source",observed_ms=1000,expires_ms=3000)
        return dict(api_version=1,samples={"a":sample,"b":sample},policies={"a":policy,"b":policy},
                    jobs=[dict(id="job",memory=40,priority=10,eligible=["a","b"])],
                    envelope=dict(version=2,mode="shadow",execution_authorized=False,budget_caps={"budget":cap},
                                  cost_options={"job":[quote("a",10),quote("b",1)]}))
    def call(self,request,now=None):
        return handle_plan(json.dumps(request).encode(),now_ms=self.NOW if now is None else now)
    def test_normal_and_v1_replay(self):
        f=self.fixture()
        status,result=self.call(f)
        self.assertEqual(status,200)
        self.assertEqual(result["placement"],{"job":"b"})
        self.assertFalse(result["execution_authorized"])
        self.assertEqual((status,result),self.call(copy.deepcopy(f)))
        e=f["envelope"]
        e["costs"]={"job":e.pop("cost_options")["job"][0]}
        e["version"]=1
        self.assertEqual(self.call(f)[1]["placement"],{"job":"a"})
    def test_expired_or_missing_not_zero(self):
        f=self.fixture()
        self.assertEqual(self.call(f,3000)[1]["placement"],{})
        f["envelope"]["cost_options"]={}
        self.assertEqual(self.call(f)[1]["reasons"],{"job":"cost-evidence-missing"})
    def test_bad_json_and_boundaries(self):
        for body in [b"not json",b'{"api_version":1,"api_version":1}',b'{"value":NaN}',b"\xff",b"["*10000]:
            self.assertEqual(handle_plan(body,now_ms=self.NOW),(400,{"api_version":1,"mode":"shadow","execution_authorized":False,"error":"invalid_request"}))
        self.assertEqual(handle_plan(b" "* (MAX_BODY_BYTES+1),now_ms=self.NOW)[0],413)
        self.assertEqual(handle_plan(b"{}",now_ms=True)[0],500)
    def test_no_authority_or_untrusted_clock(self):
        for edit in [
            lambda x:x.update(api_version=True), lambda x:x.update(now_ms=5),
            lambda x:x["envelope"].update(execution_authorized=True),
            lambda x:x["samples"]["a"].update(observed_ms=2**53),
            lambda x:x["jobs"][0].update(memory=True),
            lambda x:x["envelope"]["cost_options"]["job"][0].update(cost_minor=-1),
            lambda x:x["envelope"]["cost_options"]["job"][0].update(secret="private"),
        ]:
            f=self.fixture();edit(f);status,out=self.call(f)
            self.assertEqual(status,400)
            self.assertNotIn("private",str(out))
