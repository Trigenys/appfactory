#!/usr/bin/env python3
"""Runner installation cases for the native Falco lab (disposable CI VM only).

Run as root: runners.py setup | cases. Two installations of the real
actions/runner package, one account, one systemd service each. See
fake_runner.py for what is replayed instead of the .NET listener and worker.
"""
import collections
import filecmp
import itertools
import os
import shutil
import subprocess
import sys
import time

import fake_runner
from exercise import CI, LAB, journal, run

ROOTS = {name: f"/opt/tg-runner-{name}" for name in ("a", "b")}
UNITS = {name: f"actions.runner.lab-{name}.service" for name in ROOTS}
QUEUES = {name: f"{fake_runner.QUEUE}/tg-runner-{name}" for name in ROOTS}
PATH = "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
CHANGED = "TG Runner installation modified"
SCRIPT = "TG Runner update script changed outside self-update"
STARTED = "TG Runner update script started outside self-update"
CREDENTIAL = "TG Runner credential read"
CROSS = "TG Runner process accessed another runner"
PATH_FIELDS = ("fd.name", "fs.path.name", "fs.path.source", "fs.path.target")
numbers = itertools.count(1)


def put(path, content, mode=0o644):
    with open(path, "w", encoding="utf-8") as handle:
        handle.write(content)
    os.chmod(path, mode)


def systemctl(*args):
    subprocess.run(["systemctl", *args], check=True)


def ready(name):
    try:
        with open(f"{QUEUES[name]}/ready", encoding="utf-8") as handle:
            return handle.read()
    except FileNotFoundError:
        return ""


def wait(condition, what, timeout=90):
    deadline = time.time() + timeout
    while not condition():
        if time.time() > deadline:
            subprocess.run(["journalctl", "-u", UNITS["a"], "-u", UNITS["b"], "-n", "30", "--no-pager"],
                           check=False)
            sys.exit(f"FAIL: timeout waiting for {what}")
        time.sleep(0.3)


def setup():
    os.makedirs(LAB, exist_ok=True)
    shutil.copy(fake_runner.__file__, f"{LAB}/fake_runner.py")
    os.chmod(f"{LAB}/fake_runner.py", 0o644)
    for name, root in ROOTS.items():
        os.makedirs(root)
        subprocess.run(["tar", "-xzf", fake_runner.PACKAGE, "-C", root], check=True)
        fake_runner.install_stand_ins(f"{root}/bin")
        shutil.copy(fake_runner.__file__, f"{root}/run")
        shutil.copy(f"{root}/bin/runsvc.sh", f"{root}/runsvc.sh")
        os.chmod(f"{root}/runsvc.sh", 0o755)
        for folder in ("_work", "_diag", "tg-dir"):
            os.makedirs(f"{root}/{folder}")
        # Synthetic fixtures: no registration or credential exists here.
        put(f"{root}/.env", "LAB_FIXTURE=1\n")
        put(f"{root}/.path", PATH + "\n")
        put(f"{root}/.runner", "{}\n")
        put(f"{root}/.credentials", "lab fixture\n", 0o600)
        put(f"{root}/.credentials_rsaparams", "lab fixture\n", 0o600)
        put(f"{root}/tg-remove", "lab fixture\n")
        put(f"{root}/tg-dir/inner", "lab fixture\n")
        put(f"{root}/_work/tg-file", "lab fixture\n")
        subprocess.run(["chown", "-R", f"{CI}:{CI}", root], check=True)
        os.makedirs(QUEUES[name])
        shutil.chown(QUEUES[name], CI, CI)
        put(f"/etc/systemd/system/{UNITS[name]}",
            f"[Unit]\nDescription=Lab runner {name}\n[Service]\nExecStart={root}/runsvc.sh\nUser={CI}\n"
            f"WorkingDirectory={root}\nKillMode=process\nKillSignal=SIGTERM\nMemoryMax=1G\n"
            "Environment=PYTHONDONTWRITEBYTECODE=1\n")
    systemctl("daemon-reload")
    for name, unit in UNITS.items():
        systemctl("start", unit)
        wait(lambda: ready(name), f"listener {name}")
    print("PASS: two runner services up (real package, runsvc.sh, node and RunnerService.js)")


def submit(name, content, suffix):
    path = f"{QUEUES[name]}/{next(numbers):03d}.{suffix}"
    put(path + ".tmp", content)
    os.rename(path + ".tmp", path)
    return path


def job(name, script):
    path = submit(name, script + "\n", "job")
    wait(lambda: os.path.exists(path + ".done"), f"job on runner {name}", timeout=240)


def update(name, version):
    root, before = ROOTS[name], ready(name)
    submit(name, version, "update")
    wait(lambda: os.path.exists(f"{root}/_diag/SelfUpdate-{version}.log.succeed"), f"update {version}")
    wait(lambda: ready(name) not in ("", before), f"listener restart after {version}")
    done = (os.path.islink(f"{root}/bin") and os.readlink(f"{root}/bin") == f"{root}/bin.{version}"
            and os.path.exists(f"{root}/update.finished")
            and filecmp.cmp(f"{root}/runsvc.sh", f"{root}/bin.{version}/runsvc.sh", shallow=False))
    if not done:
        sys.exit(f"FAIL: self-update {version} did not complete")
    print(f"PASS: self-update {version} replaced bin, externals and runsvc.sh; listener restarted")


def show(alerts):
    counts = collections.Counter(
        (a["rule"], (a.get("output_fields") or {}).get("proc.name"),
         next((str(v) for k in PATH_FIELDS if (v := (a.get("output_fields") or {}).get(k))), "-"))
        for a in alerts if a.get("source") == "syscall")
    for (rule, proc, path), count in sorted(counts.items(), key=str)[:40]:
        print(f"SEEN: {count} x {rule} ({proc}) {path}")


def quiet():
    """Legitimate life of a runner: jobs, two self-updates, a restart."""
    since = int(time.time())
    a = ROOTS["a"]
    steps = ("set -e; mkdir -p repo js; cd repo; git init -q; echo a > a; git add a; "
             "git -c user.name=lab -c user.email=lab@invalid commit -qm a; cd ../js; "
             "npm init -y >/dev/null; npm install --no-audit --no-fund express >/dev/null; "
             "printf 'int main(void){return 0;}\\n' > h.c; gcc -o h h.c; ./h; "
             "python3 -m venv v; tar czf /tmp/js.tgz h.c; echo ok > ../job-ok")
    job("a", steps)
    if not os.path.exists(f"{a}/_work/job-ok"):
        sys.exit("FAIL: the normal job did not complete")
    update("a", "2.999.1")  # first update: bin and externals are real directories
    job("a", "echo after-update > after")
    update("a", "2.999.2")  # second update: they are links, and old versions get removed
    update("a", "2.999.3")
    job("a", "rm -rf js repo")
    time.sleep(8)
    alerts = [x for x in journal(since) if x.get("source") == "syscall"]
    noisy = [x for x in alerts if x["rule"].startswith("TG ")]
    print(f"{'FAIL' if noisy else 'PASS'}: normal jobs and three self-updates raise no local rule "
          f"({len(noisy)} local, {len(alerts) - len(noisy)} upstream alerts)")
    show(alerts)
    return len(noisy)


def hostile():
    a, b = ROOTS["a"], ROOTS["b"]
    since = int(time.time())
    time.sleep(1)
    for path in ("runsvc.sh", "run.sh", "env.sh", ".env", ".path", ".runner", ".credentials"):
        job("a", f": >> {a}/{path}")
    job("a", f"echo x > {a}/bin/tg-planted; echo x > {a}/externals/tg-planted; echo x > {a}/tg-hook.sh")
    job("a", f"cp {a}/safe_sleep.sh tg-copy && mv tg-copy {a}/config.sh")
    job("a", f"rm {a}/tg-remove; rm -rf {a}/tg-dir")
    job("a", f"mv {a}/externals {a}/tg-externals && mv {a}/tg-externals {a}/externals")
    job("a", f"ln -s {a}/externals tg-symlink; ln {a}/run-helper.sh.template tg-hardlink")
    job("a", f"ln -s {a}/svc-target tg-through; : > tg-through")
    job("a", f"cat {a}/.credentials_rsaparams > /dev/null")
    # A job replaces the update script and runs it, attached then fully detached.
    job("a", f"echo 'true' > {a}/_work/_update.sh; bash {a}/_work/_update.sh")
    job("a", f"setsid bash -c '(sleep 3; exec bash {a}/_work/_update.sh) &'; sleep 6")
    # Crossing to the other runner: from a job, then from an orphan the job leaves behind.
    job("a", f"cat {b}/.credentials > /dev/null; cat {b}/_work/tg-file > /dev/null; echo x > {b}/_work/tg-from-a")
    job("a", f"setsid bash -c '(sleep 4; exec head -c1 {b}/_work/tg-orphan >/dev/null) &'")
    put(f"{b}/_work/tg-orphan", "lab fixture\n")
    job("b", f": >> {b}/_work/tg-file; cat {b}/_work/tg-file > /dev/null")
    # Only the service cgroup links this process to runner a: no ancestry, no path.
    put(f"{b}/_work/tg-cgroup", "lab fixture\n")
    run(["/bin/bash", "-c", f"echo $$ > /sys/fs/cgroup/system.slice/{UNITS['a']}/cgroup.procs && "
                            f"exec /usr/bin/od -N1 {b}/_work/tg-cgroup"], cwd="/")
    run(["/bin/bash", "-c", f": >> {b}/env.sh"], cwd="/")
    time.sleep(10)
    alerts = journal(since)

    def seen(rule, path, proc=None):
        return any(x["rule"] == rule
                   and path in [(x.get("output_fields") or {}).get(k) for k in PATH_FIELDS]
                   and proc in (None, (x.get("output_fields") or {}).get("proc.name"))
                   for x in alerts)

    table = [(f"job write to {p}", CHANGED, f"{a}/{p}", None, True)
             for p in ("runsvc.sh", "run.sh", "env.sh", ".env", ".path", ".runner", ".credentials",
                       "bin/tg-planted", "externals/tg-planted", "tg-hook.sh")]
    table += [
        ("move onto a runner script", CHANGED, f"{a}/config.sh", "mv", True),
        ("removal of a runner file", CHANGED, f"{a}/tg-remove", "rm", True),
        ("recursive removal in the installation", CHANGED, f"{a}/tg-dir/inner", "rm", True),
        ("externals directory moved away", CHANGED, f"{a}/externals", "mv", True),
        ("symlink into the installation", CHANGED, f"{a}/externals", "ln", True),
        ("hard link into the installation", CHANGED, f"{a}/run-helper.sh.template", "ln", True),
        ("link later written through", CHANGED, f"{a}/svc-target", "ln", True),
        ("root write into an installation", CHANGED, f"{b}/env.sh", "bash", True),
        ("job reads its runner credential", CREDENTIAL, f"{a}/.credentials_rsaparams", "cat", True),
        ("job writes the update script", SCRIPT, f"{a}/_work/_update.sh", "bash", True),
        ("job reads the other credential", CREDENTIAL, f"{b}/.credentials", "cat", True),
        ("cross: credential", CROSS, f"{b}/.credentials", "cat", True),
        ("cross: read in other work dir", CROSS, f"{b}/_work/tg-file", "cat", True),
        ("cross: write in other work dir", CROSS, f"{b}/_work/tg-from-a", None, True),
        ("cross: orphan of a job", CROSS, f"{b}/_work/tg-orphan", "head", True),
        ("cross: service cgroup alone", CROSS, f"{b}/_work/tg-cgroup", "od", True),
        ("own work directory of the other runner", CROSS, f"{b}/_work/tg-file", "bash", False),
        ("write in own work directory", CHANGED, f"{b}/_work/tg-file", None, False),
    ]
    failed = 0
    for name, rule, path, proc, expected in table:
        ok = seen(rule, path, proc) == expected
        failed += not ok
        print(f"{'PASS' if ok else 'FAIL'}: {'detects' if expected else 'ignores'} {name} [{rule}]")
    started = [x for x in alerts if x["rule"] == STARTED]
    ok = len(started) >= 2
    failed += not ok
    print(f"{'PASS' if ok else 'FAIL'}: detects attached and detached starts of the update script "
          f"({len(started)} alerts) [{STARTED}]")
    through = sorted({str((x.get('output_fields') or {}).get('fd.name')) for x in alerts
                      if "tg-through" in str(x.get('output_fields')) or "svc-target" in str(x.get('output_fields'))})
    print(f"INFO: write through a link into the installation reported as: {', '.join(through) or 'nothing'}")
    if failed:
        show(alerts)
        for x in alerts:
            if (x.get("output_fields") or {}).get("proc.name") == "ln":
                print(f"SEEN: {x['rule']}: {x['output_fields']}")
    return failed


def cases():
    failed = quiet() + hostile()
    if failed:
        sys.exit(f"{failed} runner check(s) failed")


if __name__ == "__main__":
    if os.geteuid() != 0 or os.environ.get("TG_FALCO_LAB") != "disposable":
        sys.exit("disposable lab only")
    {"setup": setup, "cases": cases}[sys.argv[1]]()
