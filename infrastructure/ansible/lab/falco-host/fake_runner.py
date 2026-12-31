#!/usr/bin/env python3
"""Stand-in for Runner.Listener and Runner.Worker in the disposable Falco lab.

A copy of the Python interpreter named Runner.Listener runs this file as `run`,
started by the real runsvc.sh, node and RunnerService.js. The .NET listener needs
a GitHub registration, so its file operations are replayed here, including the
self-update: same order as actions/runner SelfUpdater, then the real update
script generated from the package's own bin/update.sh.template.
"""
import glob
import os
import shutil
import subprocess
import sys
import threading
import time

QUEUE = "/tmp/tg-queue"
PACKAGE = "/srv/tg-lab/actions-runner.tar.gz"
CREDENTIALS = (".runner", ".credentials", ".credentials_rsaparams")


def install_stand_ins(bin_dir):
    for name in ("Runner.Listener", "Runner.Worker"):
        target = os.path.join(bin_dir, name)
        shutil.copy("/usr/bin/python3", target)
        os.chmod(target, 0o755)


def worker(job):
    # Like the real worker: the step script is run from _work/_temp, never from /tmp, and
    # started from a pool thread rather than the main thread.
    os.makedirs("_work/_temp", exist_ok=True)
    script = shutil.copy(job, os.path.abspath("_work/_temp/tg-step.sh"))
    step = threading.Thread(target=subprocess.run, args=(["/bin/bash", script],),
                            kwargs={"cwd": "_work", "stdin": subprocess.DEVNULL, "check": False})
    step.start()
    step.join()


def self_update(root, version):
    stage = f"{root}/_work/_update"
    shutil.rmtree(stage, ignore_errors=True)
    os.makedirs(stage)
    subprocess.run(["/usr/bin/tar", "-xzf", PACKAGE, "-C", stage], check=True)
    install_stand_ins(f"{stage}/bin")
    current = [os.path.realpath(f"{root}/bin"), os.path.realpath(f"{root}/externals")]
    for folder in ("bin", "externals"):
        shutil.copytree(f"{stage}/{folder}", f"{root}/{folder}.{version}", symlinks=True)
    for entry in os.scandir(stage):
        if entry.is_file():
            if os.path.exists(f"{root}/{entry.name}"):
                os.remove(f"{root}/{entry.name}")
            shutil.copy2(entry.path, f"{root}/{entry.name}")
    with open(f"{root}/.runner_migrated", "w", encoding="utf-8") as handle:
        handle.write("{}\n")
    for old in glob.glob(f"{root}/bin.*") + glob.glob(f"{root}/externals.*"):
        if old not in current and not old.endswith(f".{version}"):
            shutil.rmtree(old)
    with open(f"{root}/bin.{version}/update.sh.template", encoding="utf-8-sig") as handle:
        script = handle.read()
    for key, value in {
        "_PROCESS_ID_": str(os.getpid()),
        "_RUNNER_PROCESS_NAME_": "Runner.Listener",
        "_ROOT_FOLDER_": root,
        "_EXIST_RUNNER_VERSION_": "previous",
        "_DOWNLOAD_RUNNER_VERSION_": version,
        "_UPDATE_LOG_": f"{root}/_diag/SelfUpdate-{version}.log",
        "_RESTART_INTERACTIVE_RUNNER_": "0",
    }.items():
        script = script.replace(key, value)
    with open(f"{root}/_work/_update.sh", "w", encoding="utf-8") as handle:
        handle.write(script)
    subprocess.Popen(["/usr/bin/bash", f"{root}/_work/_update.sh"])


def listen():
    root = os.getcwd()
    queue = f"{QUEUE}/{os.path.basename(root)}"
    for name in CREDENTIALS:
        with open(f"{root}/{name}", "rb") as handle:
            handle.read()
    with open(f"{queue}/ready", "w", encoding="utf-8") as handle:
        handle.write(str(os.getpid()))
    while True:
        for job in sorted(glob.glob(f"{queue}/*.job") + glob.glob(f"{queue}/*.update")):
            taken = f"{job}.taken"
            os.rename(job, taken)
            if job.endswith(".update"):
                with open(taken, encoding="utf-8") as handle:
                    self_update(root, handle.read().strip())
                sys.exit(3)  # RunnerService.js restarts the listener after an update.
            subprocess.run([f"{root}/bin/Runner.Worker", os.path.abspath(__file__), "worker", taken],
                           stdin=subprocess.DEVNULL, check=False)
            with open(f"{job}.done", "w", encoding="utf-8") as handle:
                handle.write("done\n")
        time.sleep(0.3)


if __name__ == "__main__":
    if sys.argv[1:2] == ["worker"]:
        worker(sys.argv[2])
    else:
        listen()
