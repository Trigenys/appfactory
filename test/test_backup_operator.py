import importlib.util
import pathlib
import tempfile
import unittest
import hashlib
import os
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("operator",pathlib.Path(__file__).resolve().parents[1]/"scripts/vps/backup_operator.py")
op=importlib.util.module_from_spec(spec);spec.loader.exec_module(op)
S="virtual-learn-trust-backup.service";T="virtual-learn-trust-backup.timer"
def policy():
    return {"uid":1000,"service":S,"timer":T,"files":{"/approved/"+S:"a"*64,"/approved/"+T:"b"*64,"/approved/backup.py":"c"*64},"output":"/approved/output","maxLocalBytes":1024,"maxLocalFiles":4,"minFreeBytes":1024}
def fixture(**changes):
    service={"LoadState":"loaded","FragmentPath":"/approved/"+S,"DropInPaths":"","NeedDaemonReload":"no","MemoryMax":"268435456","MemorySwapMax":"0","CPUQuotaPerSecUSec":"500ms","TasksMax":"64","Result":"success","ActiveState":"inactive"}
    timer={"LoadState":"loaded","FragmentPath":"/approved/"+T,"DropInPaths":"","NeedDaemonReload":"no","UnitFileState":"enabled","ActiveState":"active"}
    service.update(changes)
    commands=[]
    def runner(args):
        commands.append(args)
        if args[0]=="/usr/bin/loginctl":
            assert args==["/usr/bin/loginctl","show-user","1000","-p","Linger","--value"]
            return 0,"yes"
        assert args[:5]==["/usr/bin/systemctl","--user","show","--no-pager","--all"]
        assert args[-1] in (S,T)
        return 0,"\n".join(k+"="+v for k,v in (service if args[-1]==S else timer).items())
    return runner,commands
class OperatorTest(unittest.TestCase):
    def test_fixed_readonly_calls_and_no_fabricated_backup_proof(self):
        runner,commands=fixture()
        r=op.inspect(policy(),runner,lambda d:True,lambda d:True)
        self.assertEqual(len(commands),3)
        self.assertTrue(r["configuredLimitsVerified"])
        self.assertTrue(r["timerActive"])
        self.assertTrue(r["lingerEnabled"])
        self.assertIsNone(r["lastVerifiedServiceBackupAt"])
        self.assertNotIn("FragmentPath",r)
    def test_limits_and_disk_fail_closed(self):
        runner,_=fixture(MemoryMax="infinity")
        r=op.inspect(policy(),runner,lambda d:True,lambda d:False)
        self.assertFalse(r["configuredLimitsVerified"])
        self.assertFalse(r["localDiskBudgetVerified"])
    def test_effective_unit_drift_rejected(self):
        for fields in ({"DropInPaths":"/tmp/override.conf"},{"FragmentPath":"/other.service"},{"LoadState":"not-found"},{"NeedDaemonReload":"yes"},{"FragmentPath":"/approved/"+T}):
            runner,_=fixture(**fields)
            with self.assertRaisesRegex(op.OpsError,"EFFECTIVE_UNIT_DRIFT"):
                op.inspect(policy(),runner,lambda d:True,lambda d:True)
    def test_hash_drift_and_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/"unit"
            p.write_bytes(b"fixture");p.chmod(0o600)
            data={"uid":os.getuid(),"files":{str(p):hashlib.sha256(b"fixture").hexdigest()}}
            self.assertTrue(op.checked_files(data))
            p.write_bytes(b"drift")
            with self.assertRaisesRegex(op.OpsError,"FILE_HASH"):op.checked_files(data)
            q=pathlib.Path(d)/"link";q.symlink_to(p)
            with self.assertRaisesRegex(op.OpsError,"FILE_IDENTITY"):op.checked_files({"uid":os.getuid(),"files":{str(q):"a"*64}})
    def test_disk_budget_and_unexpected_entries(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d);p.chmod(0o700)
            data={"uid":os.getuid(),"output":d,"maxLocalFiles":2,"maxLocalBytes":20,"minFreeBytes":1}
            f=p/"snapshot";f.write_bytes(b"x"*10);f.chmod(0o600)
            self.assertTrue(op.disk_budget(data))
            f.write_bytes(b"x"*20)
            self.assertFalse(op.disk_budget(data))
            f.unlink();(p/"link").symlink_to("/tmp")
            with self.assertRaisesRegex(op.OpsError,"OUTPUT_UNEXPECTED_ENTRY"):op.disk_budget(data)
    def test_policy_rejects_untrusted_path(self):
        with tempfile.TemporaryDirectory() as d:
            p=pathlib.Path(d)/"contract.json";p.write_text("{}")
            with self.assertRaises(op.OpsError):op.contract(p,1000)
if __name__=="__main__":unittest.main()
