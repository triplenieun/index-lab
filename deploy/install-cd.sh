#!/usr/bin/env bash
set -euo pipefail
cd -P -- "$(dirname -- "$0")/.."
[[ $EUID == 0 && $# == 1 ]] || { echo 'Usage: sudo bash deploy/install-cd.sh OWNER/REPO' >&2; exit 1; }
state=/var/lib/index-lab
[[ -d $state && ! -L $state && $(stat -c %u:%a "$state") == 0:700 && -f $state/public-ip ]] ||
    { echo 'Complete the HTTPS rollout first.' >&2; exit 1; }
docker compose config -q
python3 -I deploy/auto_deploy.py --configure "$1"
install -m 0700 deploy/auto_deploy.py "$state/auto_deploy.py"
install -m 0644 deploy/index-lab-deploy.{service,timer} /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now index-lab-deploy.timer
systemctl list-timers index-lab-deploy.timer
