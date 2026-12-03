#!/usr/bin/env python3
"""Reusable host-local systemd backup operator; no SSH or privileged setup.

An independently authorized launcher must supply a reviewed, root-owned
contract file. The operator runs AS the service owner, never root, never
arbitrary shell. No credential file contents, journal text, or paths in receipts.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import pwd
import stat
import subprocess
import time

class OpsError(Exception):
    pass

def require(ok, code):
    if not ok:
        raise OpsError(code)

def integer(v, low, high):
    return type(v) is int and low <= v <= high

def digest(p):
    h=hashlib.sha256()
    with p.open("rb") as f:
        for b in iter(lambda:f.read(65536), b""):
            h.update(b)
    return h.hexdigest()

def contract(path, uid):
    # Only root-owned policy in a root-owned, non-writable directory tree.
    require(path.is_absolute() and path.resolve()==path, "POLICY_PATH")
    for parent in (path, *path.parents):
        st=parent.lstat()
        require(st.st_uid==0 and not st.st_mode & 0o022, "POLICY_OWNERSHIP")
    require(path.is_file() and path.stat().st_size<=8192,"POLICY_FILE")
    d=json.loads(path.read_text())
    require(type(d) is dict and set(d)=={"schema","uid","service","timer","files","output","minFreeBytes","maxLocalBytes","maxLocalFiles"} and d["schema"]==1,"POLICY_SCHEMA")
    require(integer(d["uid"],1,2**31-1) and d["uid"]==uid,"SERVICE_IDENTITY")
    require(type(d["service"]) is str and re.fullmatch(r"[a-z][a-z0-9-]{1,100}\.service",d["service"]) and d["timer"]==d["service"][:-8]+".timer","UNIT_SCOPE")
    require(type(d["files"]) is dict and 3<=len(d["files"])<=12,"FILE_SCOPE")
    for name,value in d["files"].items():
        require(type(name) is str and name.startswith("/") and type(value) is str and re.fullmatch(r"[0-9a-f]{64}",value),"FILE_SCOPE")
    require(type(d["output"]) is str and d["output"].startswith("/") and integer(d["minFreeBytes"],1,2**50) and integer(d["maxLocalBytes"],1,2**40) and integer(d["maxLocalFiles"],1,10000),"DISK_POLICY")
    return d

def checked_files(d):
    for name,expected in d["files"].items():
        p=Path(name)
        require(p.resolve()==p and p.is_file(),"FILE_IDENTITY")
        st=p.lstat()
        require(st.st_uid in (0,d["uid"]) and not st.st_mode&0o022 and st.st_size<=16*1024*1024,"FILE_OWNERSHIP")
        require(digest(p)==expected,"FILE_HASH")
    return True

def disk_budget(d):
    p=Path(d["output"])
    require(p.resolve()==p and p.is_dir(),"OUTPUT_SCOPE")
    st=p.lstat()
    require(st.st_uid==d["uid"] and not st.st_mode&0o077,"OUTPUT_OWNERSHIP")
    n=size=0
    for entry in p.iterdir():
        s=entry.lstat()
        require(stat.S_ISREG(s.st_mode) and s.st_uid==d["uid"] and not s.st_mode&0o077,"OUTPUT_UNEXPECTED_ENTRY")
        n+=1;size+=s.st_size
        if n>=d["maxLocalFiles"] or size>=d["maxLocalBytes"]:return False
    v=os.statvfs(p)
    return v.f_bavail*v.f_frsize>=d["minFreeBytes"]

def call(args, timeout=20):
    env={"PATH":"/usr/bin:/bin","LANG":"C","HOME":pwd.getpwuid(os.getuid()).pw_dir,"XDG_RUNTIME_DIR":"/run/user/"+str(os.getuid()),
         "DBUS_SESSION_BUS_ADDRESS":"unix:path=/run/user/"+str(os.getuid())+"/bus"}
    try:
        r=subprocess.run(args,env=env,stdin=subprocess.DEVNULL,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,timeout=timeout,check=False)
    except (OSError,subprocess.SubprocessError):
        raise OpsError("SYSTEMD_UNAVAILABLE") from None
    return r.returncode,r.stdout.strip()

def properties(unit,names,runner=call):
    rc,raw=runner(["/usr/bin/systemctl","--user","show","--no-pager","--all","--property="+",".join(names),unit])
    require(rc==0,"UNIT_INSPECTION")
    result={}
    for line in raw.splitlines():
        k,sep,v=line.partition("=")
        require(sep and k in names and k not in result,"UNIT_PROPERTIES")
        result[k]=v
    require(set(result)==set(names),"UNIT_PROPERTIES")
    return result

def inspect(d,runner=call,files=checked_files,disk=disk_budget):
    hashes=files(d)
    service=properties(d["service"],["LoadState","FragmentPath","DropInPaths","NeedDaemonReload","MemoryMax","MemorySwapMax","CPUQuotaPerSecUSec","TasksMax","Result","ActiveState"],runner)
    timer=properties(d["timer"],["LoadState","FragmentPath","DropInPaths","NeedDaemonReload","UnitFileState","ActiveState"],runner)
    for v,unit in ((service,d["service"]),(timer,d["timer"])):
        require(v["LoadState"]=="loaded" and v["FragmentPath"] in d["files"] and Path(v["FragmentPath"]).name==unit and v["DropInPaths"]=="" and v["NeedDaemonReload"]=="no","EFFECTIVE_UNIT_DRIFT")
    # systemctl emits CPU quota as a duration, not a percentage.
    bounded=(service["MemoryMax"]=="268435456" and service["MemorySwapMax"]=="0" and service["CPUQuotaPerSecUSec"] in ("500ms","500000us") and service["TasksMax"]=="64")
    rc,linger=runner(["/usr/bin/loginctl","show-user",str(d["uid"]),"-p","Linger","--value"])
    require(rc==0 and linger in ("yes","no"),"LINGER_UNKNOWN")
    return {"schema":1,"observedAt":int(time.time()),"service":d["service"],"timer":d["timer"],
            "unitHashesVerified":hashes,"configuredLimitsVerified":bounded,"localDiskBudgetVerified":disk(d),
            "lingerEnabled":linger=="yes","timerEnabled":timer["UnitFileState"]=="enabled",
            "timerActive":timer["ActiveState"]=="active","serviceResult":service["Result"] if service["Result"] in ("success","exit-code","timeout","signal","resources") else "unknown",
            "serviceActive":service["ActiveState"] in ("active","activating"),"lastVerifiedServiceBackupAt":None}
def main():
    p=argparse.ArgumentParser()
    p.add_argument("action",choices=["inspect"])
    p.add_argument("--contract",type=Path,required=True)
    a=p.parse_args()
    require(os.getuid()!=0 and os.getuid()==os.geteuid(),"UNPRIVILEGED_OWNER_REQUIRED")
    print(json.dumps(inspect(contract(a.contract,os.getuid())),sort_keys=True))
if __name__=="__main__":
    try:main()
    except OpsError as e:
        # Only internal fixed error codes; never underlying provider text.
        print(json.dumps({"status":"BLOCKED","code":str(e)}))
        raise SystemExit(1)
    except (OSError,ValueError,TypeError):
        print('{"status":"BLOCKED","code":"HOST_INSPECTION_FAILED"}')
        raise SystemExit(1)
