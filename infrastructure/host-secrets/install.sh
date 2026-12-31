#!/bin/sh
# Installs the agent and creates the host identity. Run as root:
#   sh install.sh <host-id> <appfactory-url>
# The timer is not enabled: do that once the printed public identity is in the reviewed catalog.
set -eu
[ "$#" -eq 2 ] || { echo "usage: install.sh <host-id> <appfactory-url>" >&2; exit 2; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
apt-get install -y -qq --no-install-recommends age openssl >/dev/null
install -m 0755 "$here/appfactory-host-secrets" /usr/local/sbin/appfactory-host-secrets
install -m 0644 "$here/appfactory-host-secrets.service" "$here/appfactory-host-secrets.timer" /etc/systemd/system/
systemctl daemon-reload
/usr/local/sbin/appfactory-host-secrets enroll "$1" "$2"
