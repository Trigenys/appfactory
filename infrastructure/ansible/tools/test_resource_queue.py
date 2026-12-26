import copy
import json
import unittest

from resource_queue import enqueue,new_queue,rank,recommend,retire


def job(i,priority=1,memory=10,nodes=None):
    return dict(id=i,priority=priority,memory=memory,eligible=["node"] if nodes is None else nodes)


class QueueTest(unittest.TestCase):
    def test_age_saturation_beats_new_priority_and_ties(self):
        queue,_=enqueue(new_queue(aging_ms=10),job("long"),enqueued_ms=10)
        queue,_=enqueue(queue,job("new",100),enqueued_ms=1000)
        self.assertEqual([r["id"] for r in rank(queue,now_ms=1000)],["long","new"])
        self.assertEqual(rank(queue,now_ms=1000)[0]["effective_priority"],100)
        q,_=enqueue(new_queue(aging_ms=10),job("old"),enqueued_ms=10)
        q,_=enqueue(q,job("urgent",100),enqueued_ms=11)
        self.assertEqual(rank(q,now_ms=11)[0]["id"],"urgent")
        a,_=enqueue(new_queue(),job("z",10),enqueued_ms=1)
        a,_=enqueue(a,job("a",10,memory=1),enqueued_ms=1)
        self.assertEqual([r["id"] for r in rank(a,now_ms=1)],["a","z"])

    def test_bounds_and_replay_after_rehydration(self):
        initial=new_queue(max_active=1,max_records=2)
        a,status=enqueue(initial,job("a"),enqueued_ms=10)
        self.assertEqual(status,"queued")
        self.assertEqual(initial["items"],{})
        self.assertEqual(enqueue(a,job("b"),enqueued_ms=11),(a,"queue-full"))
        retired,status=retire(a,"a",retired_ms=12,reason="reviewed")
        self.assertEqual(status,"retired")
        rehydrated=json.loads(json.dumps(retired))
        self.assertEqual(enqueue(rehydrated,job("a"),enqueued_ms=10),(retired,"existing"))
        self.assertEqual(retire(rehydrated,"a",retired_ms=12,reason="reviewed"),(retired,"existing"))
        with self.assertRaises(ValueError):
            enqueue(rehydrated,job("a",priority=2),enqueued_ms=10)
        with self.assertRaises(ValueError):
            retire(rehydrated,"a",retired_ms=13,reason="reviewed")
        b,_=enqueue(rehydrated,job("b"),enqueued_ms=13)
        b,_=retire(b,"b",retired_ms=14,reason="cancelled")
        self.assertEqual(enqueue(b,job("c"),enqueued_ms=15),(b,"history-full"))
        self.assertEqual(rank(b,now_ms=15),[])

    def test_validate_and_clock_regression(self):
        for kwargs in (dict(max_active=101),dict(max_records=501),dict(max_active=2,max_records=1),dict(aging_ms=0)):
            with self.assertRaises(ValueError):
                new_queue(**kwargs)
        q,_=enqueue(new_queue(),job("a"),enqueued_ms=10)
        for args in (dict(job("bad"),priority=True),dict(job("bad"),eligible=["node","node"]),
                     dict(job("bad"),predicted_bytes=True),dict(job("bad"),unrecognized="data")):
            with self.assertRaises(ValueError):
                enqueue(q,args,enqueued_ms=10)
        with self.assertRaises(ValueError):
            enqueue(q,job("b"),enqueued_ms=9)
        with self.assertRaises(ValueError):
            rank(q,now_ms=9)
        with self.assertRaises(ValueError):
            retire(q,"a",retired_ms=9,reason="cancelled")
        corrupted=copy.deepcopy(q)
        corrupted["items"]["a"]["enqueued_ms"]=11
        with self.assertRaises(ValueError):
            rank(corrupted,now_ms=20)

    def test_joint_planner_respects_aged_rank_and_safety(self):
        q,_=enqueue(new_queue(aging_ms=10),job("old",1,memory=10),enqueued_ms=10)
        q,_=enqueue(q,job("urgent",100,memory=20),enqueued_ms=1000)
        sample=dict(observed_ns=1000*10**6,available_bytes=30,disk_free_bytes=100,
                    memory_psi=1,cpu_psi=1,io_psi=1)
        policy=dict(reserve_bytes=10,min_disk_bytes=0,max_age_seconds=2,
                    max_memory_psi=5,max_cpu_psi=5,max_io_psi=5)
        evidence=dict(observed_ms=999,expires_ms=2000,evidence_id="fixture")
        options={i:[dict(evidence,budget_id="period",node_id="node",cost_minor=10)]
                 for i in ("old","urgent")}
        cap={"period":dict(evidence,cap_minor=10)}
        before=copy.deepcopy(q)
        result=recommend(q,{"node":sample},{"node":policy},now_ns=1000*10**6,
                         cost_options=options,budget_caps=cap)
        self.assertEqual(result["queue_order"],["old","urgent"])
        self.assertEqual(result["placement"],{"old":"node"})
        self.assertEqual(result["deferred"],["urgent"])
        self.assertFalse(result["execution_authorized"])
        self.assertEqual(q,before)
        self.assertEqual(result,recommend(json.loads(json.dumps(q)),{"node":sample},{"node":policy},
                         now_ns=1000*10**6,cost_options=options,budget_caps=cap))
        q,_=retire(q,"old",retired_ms=1000,reason="reviewed")
        result=recommend(q,{"node":sample},{"node":policy},now_ns=1000*10**6,
                         cost_options={"urgent":options["urgent"]},budget_caps=cap)
        self.assertEqual(result["placement"],{"urgent":"node"})
        # Old age cannot override unavailable or stale budget evidence.
        result=recommend(q,{"node":sample},{"node":policy},now_ns=1000*10**6,
                         cost_options={"urgent":options["urgent"]},budget_caps={})
        self.assertEqual(result["placement"],{})

    def test_continuous_urgent_arrivals_cannot_overtake_saturated_oldest(self):
        q,_=enqueue(new_queue(max_active=2,aging_ms=10),job("old"),enqueued_ms=1)
        for step in range(1,100):
            now=1+10*step
            request_id=f"urgent-{step}"
            q,_=enqueue(q,job(request_id,100),enqueued_ms=now)
            ordered=rank(q,now_ms=now)
            if step<99:
                self.assertEqual(ordered[0]["id"],request_id)
                q,_=retire(q,request_id,retired_ms=now,reason="reviewed")
            else:
                self.assertEqual(ordered[0]["id"],"old")
                self.assertEqual(ordered[0]["effective_priority"],100)

    def test_rank_capacity_and_equal_time_permutation(self):
        a,b=new_queue(),new_queue()
        ids=[f"j{i:03}" for i in range(100)]
        for i in ids:
            a,status=enqueue(a,job(i,90),enqueued_ms=1)
            self.assertEqual(status,"queued")
        for i in reversed(ids):
            b,_=enqueue(b,job(i,90),enqueued_ms=1)
        self.assertEqual(rank(a,now_ms=1),rank(b,now_ms=1))
        self.assertEqual([r["id"] for r in rank(a,now_ms=1)],ids)
        self.assertEqual(enqueue(a,job("overflow"),enqueued_ms=2),(a,"queue-full"))
