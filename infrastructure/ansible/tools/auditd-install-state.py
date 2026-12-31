#!/usr/bin/env python3
"""Durable SEC-02D package journal; no service or package mutations."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

ROOT = Path('/var/lib/trigenys-sec02d')
PLAN = ROOT / 'install-plan.json'
SEAL = ROOT / 'install-sealed.json'
MARKER = ROOT / 'installed.json'
MASK = Path('/etc/systemd/system/auditd.service')
POLICY = Path('/usr/sbin/policy-rc.d')
DPKG_STATUS = Path('/var/lib/dpkg/status')
VERSION = '1:3.1.2-2.1ubuntu0.1'
ACTIVATION_PATHS = (
    ROOT / 'rules.json', ROOT / 'auditd.conf.before',
    Path('/usr/local/libexec/trigenys-auditd-rules.py'),
    Path('/etc/systemd/system/auditd.service.d'),
)


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


def run(*args):
    result = subprocess.run(args, text=True, capture_output=True, check=False,
                            env={**os.environ, 'LC_ALL': 'C'}, timeout=45)
    require(result.returncode == 0, f'command failed: {args[0]} {args[1]}; rc={result.returncode}')
    return result.stdout.strip()


def digest(data):
    return hashlib.sha256(data).hexdigest()


def owned_root():
    st = ROOT.lstat()
    require(stat.S_ISDIR(st.st_mode) and st.st_uid == st.st_gid == 0
            and stat.S_IMODE(st.st_mode) == 0o700, 'unsafe installation journal directory')


def read_private(path):
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, 'rb') as stream:
            st = os.fstat(stream.fileno())
            require(stat.S_ISREG(st.st_mode) and st.st_uid == st.st_gid == 0
                    and st.st_nlink == 1 and stat.S_IMODE(st.st_mode) == 0o600
                    and st.st_size <= 65536, 'unsafe installation journal file')
            return stream.read(65537)
    except OSError as exc:
        raise RuntimeError('missing or unsafe installation journal file') from exc


def read_json(data, error):
    try:
        obj = json.loads(data)
    except (ValueError, UnicodeError) as exc:
        raise RuntimeError(error) from exc
    require(isinstance(obj, dict), error)
    return obj


def load_plan(approved_digest):
    owned_root()
    raw = read_private(PLAN)
    plan = read_json(raw, 'invalid install plan')
    require(plan.get('version') == VERSION, 'unexpected planned package version')
    lines = plan.get('inst_lines')
    packages = plan.get('packages')
    require(isinstance(lines, list) and 0 < len(lines) <= 64 and
            all(isinstance(line, str) and len(line) <= 512 for line in lines),
            'legacy or invalid install plan: no validated simulation lines')
    derived = []
    for line in lines:
        fields = line.split()
        require(len(fields) >= 4 and fields[0] == 'Inst' and
                re.fullmatch(r'[a-z0-9][a-z0-9+.-]*(?::[a-z0-9]+)?', fields[1]) and
                re.fullmatch(r'\([0-9][0-9A-Za-z.+:~_-]*', fields[2]),
                'invalid simulation addition line')
        derived.append(fields[1] + '=' + fields[2][1:])
    require(len(set(derived)) == len(derived) and packages == derived and
            derived.count('auditd=' + VERSION) == 1, 'planned package set mismatch')
    require(re.fullmatch(r'[0-9a-f]{64}', approved_digest) is not None and
            plan.get('transaction_sha256') == approved_digest ==
            digest('\n'.join(sorted(lines)).encode()), 'install plan digest mismatch')
    for key in ('initial_enabled', 'initial_failure'):
        require(type(plan.get(key)) is int and plan[key] in (0, 1),
                'invalid preinstall kernel baseline')
    return plan, raw


def fsync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def fsync_file(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    try:
        require(stat.S_ISREG(os.fstat(fd).st_mode), 'unsafe sync target')
        os.fsync(fd)
    finally:
        os.close(fd)


def write_atomic(path, data, replace_empty=False):
    encoded = json.dumps(data, sort_keys=True).encode() + b'\n'
    fd, tmp = tempfile.mkstemp(prefix='.' + path.name + '.', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            os.fchown(stream.fileno(), 0, 0)
            os.fchmod(stream.fileno(), 0o600)
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        if replace_empty:
            require(read_private(path) == b'', 'existing marker changed')
            os.replace(tmp, path)
            tmp = None
        else:
            # Atomic publication inside root-only journal; concurrent operator
            # maintenance is excluded. Avoid a two-link crash window.
            require(not os.path.lexists(path), 'installation journal changed')
            os.rename(tmp, path)
            tmp = None
        fsync_dir(path.parent)
    finally:
        if tmp is not None:
            os.unlink(tmp)


def no_existing_activation():
    require(not any(os.path.lexists(path) for path in ACTIVATION_PATHS),
            'activation evidence present; cannot recover install marker')
    require(MASK.is_symlink() and os.readlink(MASK) == '/dev/null',
            'owned service mask missing or unexpected')
    require(run('systemctl', 'show', '-p', 'UnitFileState', '--value', 'auditd.service') == 'masked',
            'service mask not effective')
    require(run('systemctl', 'show', '-p', 'ActiveState', '--value', 'auditd.service') == 'inactive',
            'auditd service not inactive')
    require(not os.path.lexists(POLICY), 'policy-rc.d present; console review required')
    require(run('dpkg', '--audit') == '', 'dpkg state not clean')


def kernel_baseline(plan):
    values = {}
    for line in run('/usr/sbin/auditctl', '-s').splitlines():
        fields = line.split()
        if len(fields) == 2 and fields[1].isdigit():
            values[fields[0]] = int(fields[1])
    require(values.get('pid') == 0 and values.get('enabled') in (0, 1)
            and values.get('failure') in (0, 1), 'unsafe or active kernel audit policy')
    require(values['enabled'] == plan['initial_enabled'] and
            values['failure'] == plan['initial_failure'], 'kernel baseline changed since preflight')
    require(run('/usr/sbin/auditctl', '-l') in ('', 'No rules'), 'kernel audit rules present')


def verify_packages(plan):
    for entry in plan['packages']:
        name, version = entry.split('=', 1)
        require(run('dpkg-query', '-W', '-f=${Version}\t${db:Status-Status}', name)
                == version + '\tinstalled', 'planned package version or state mismatch')
    require(run('apt-mark', 'showhold', 'auditd') in ('auditd', 'auditd:amd64'),
            'auditd exact version not held')


def seal(plan_raw):
    require(not os.path.lexists(SEAL) and not os.path.lexists(MARKER),
            'installation journal already exists')
    # Ensure the recorded plan and startup mask reach stable storage before dpkg.
    fsync_file(PLAN)
    fsync_dir(ROOT.parent)
    fsync_dir(ROOT)
    fsync_dir(MASK.parent)
    write_atomic(SEAL, {'plan_sha256': digest(plan_raw)})
    return True


def complete(plan, plan_raw, recover, check):
    require(read_json(read_private(SEAL), 'invalid installation seal') ==
            {'plan_sha256': digest(plan_raw)}, 'installation seal mismatch')
    kernel_baseline(plan)
    verify_packages(plan)
    expected = {'version': VERSION, 'initial_enabled': plan['initial_enabled'],
                'initial_failure': plan['initial_failure'],
                'transaction_sha256': plan['transaction_sha256']}
    existing = os.path.lexists(MARKER)
    if existing:
        old = read_private(MARKER)
        if old != b'':
            require(read_json(old, 'invalid package ownership marker') == expected,
                    'invalid package ownership marker')
            # Recheck and fsync even for a valid replay.
            if not check:
                fsync_file(MARKER)
                fsync_dir(ROOT)
            return False
        require(recover, 'empty package ownership marker; approved recovery required')
    if check:
        return False
    # dpkg selections (including hold) and mask must persist before publication.
    # Flush installed package and dpkg metadata filesystems before claiming durable success.
    for directory in ('/usr', '/etc', '/var/lib/dpkg'):
        run('sync', '-f', directory)
    fsync_file(DPKG_STATUS)
    fsync_dir(DPKG_STATUS.parent)
    fsync_file(PLAN)
    fsync_file(SEAL)
    fsync_dir(ROOT.parent)
    fsync_dir(ROOT)
    fsync_dir(MASK.parent)
    write_atomic(MARKER, expected, replace_empty=existing)
    return True


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=['seal', 'finalize', 'recover'])
    parser.add_argument('digest')
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    require(os.geteuid() == 0, 'root required')
    virt = subprocess.run(['systemd-detect-virt', '--container', '--quiet'], check=False, timeout=5)
    require(virt.returncode == 1, 'requires independent kernel, not a container')
    require(not args.check or args.action == 'recover', 'invalid check action')
    plan, raw = load_plan(args.digest)
    no_existing_activation()
    if args.action == 'seal':
        changed = seal(raw)
    else:
        changed = complete(plan, raw, args.action == 'recover', args.check)
    print(json.dumps({'changed': changed, 'action': args.action, 'masked': True}))


if __name__ == '__main__':
    try:
        main()
    except Exception as exc:
        print(json.dumps({'changed': False, 'error': str(exc), 'operator_review': True}), file=sys.stderr)
        raise SystemExit(1)
