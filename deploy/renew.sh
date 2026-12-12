#!/usr/bin/env bash
set -euo pipefail

state=/var/lib/index-lab
docker run --rm -v "$state/letsencrypt:/etc/letsencrypt" -v "$state/acme:/acme" \
  certbot/certbot:v5.11.0 renew --cert-name index-lab --quiet \
  --deploy-hook 'touch /etc/letsencrypt/.reload-pending' "$@"
if [[ -f "$state/letsencrypt/.reload-pending" ]]; then
    gateway=$(docker ps -q --filter label=com.docker.compose.project=portfolio \
        --filter label=com.docker.compose.service=nginx)
    docker exec "$gateway" nginx -t
    docker exec "$gateway" nginx -s reload
    rm "$state/letsencrypt/.reload-pending"
fi
