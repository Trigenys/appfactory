# One account per self-hosted CI runner

`playbooks/manage-runner-isolation.yml` moves GitHub Actions runners that share an
account to one account each, without registering them again.

## What changes

For every `actions.runner.*.service` of the host:

- a regular account (no login shell, locked password, no sudo, no `docker` or
  other group) with a `0750` home and a `0700` `~/.ssh`;
- the installation directory is given to that account and closed to others
  (`0750`); it stays where it is, so the registration, caches and the links made
  by runner self-update remain valid;
- a drop-in `<unit>.d/50-isolation.conf`: new `User=`, `KillMode=mixed`, no new
  privileges, no capabilities, private `/tmp` and devices, read-only system,
  only its own home visible, the other installations inaccessible, other users'
  processes hidden, kernel and control group settings protected.

The unit installed by the runner is not edited and its memory and CPU ceilings are
unchanged. The original account is kept.

## Before

- No job is running and none is about to start.
- No job needs `sudo`, Docker, or a tool or cache under the home of the shared
  account. Caches under a home are rebuilt in the new one.
- The playbook refuses a busy runner and an installation whose `.env` or `.path`
  point into the original home.

## Use

In a private variables file, declare every runner of the host:

```yaml
approved_host_id: <inventory host>
runner_isolation_review_approved: true
runner_isolation_apply_approved: true
runner_isolation_runners:
  - {unit: <runner unit>.service, user: <new account>}
```

```bash
ansible-playbook -i <private inventory> --limit <host> -e @<private variables> \
  -e runner_isolation_action=apply --check playbooks/manage-runner-isolation.yml
```

Review the plan, then run the same command without `--check`. Runners move one at
a time; a runner that does not start is put back on its original account and the
play stops. A second run changes nothing and restarts nothing.

Then refresh the controls that name accounts:

1. auditd: `manage-auditd-rules.yml -e auditd_rules_action=upgrade`, with
   `--check` first, adds watches for the new account homes;
2. Falco: declare `user:` for each runner in `falco_ci_runners` and run
   `install` again ([FALCO-HOST.md](FALCO-HOST.md)).

## Rollback

`-e runner_isolation_action=rollback` (with `--check` first) removes the drop-in,
gives the directory back to the account of the unit and restarts it. The new
accounts and their homes are kept, unused. Then run the auditd and Falco steps
again without the per-runner `user:`.

## Do not

Do not run a runner installer or upgrade script that sets the ownership or
rewrites the unit with the former shared account on an isolated runner. Runner
self-update is not affected.

## Limits

- The runners still share the kernel and the network, including services that
  listen on the loopback interface.
- A job can still leave something behind in its own account or installation for a
  later job of the same repository.
- Proven with stand-in listeners on a hosted VM. Real runners, their jobs and a
  self-update are checked only at application.
