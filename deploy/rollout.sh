#!/usr/bin/env bash
# Run as root on the existing OCI portfolio host. See deploy/README.md.
set -Eeuo pipefail
cd -P -- "$(dirname -- "$0")/.."

fail() { echo "$*" >&2; exit 1; }
[[ $EUID == 0 ]] || fail "Run with sudo."
mode=${1:?Choose http, https, activate, or update.}
case "$mode" in http|https|activate|update) ;; *) fail "Choose http, https, activate, or update." ;; esac
portfolio=${PORTFOLIO_DIR:-"$(dirname -- "$PWD")/portfolio"}
state=/var/lib/index-lab
ip_file="$state/public-ip"
config="$portfolio/nginx.conf"
override="$portfolio/compose.override.yaml"
gateway() {
    local files=(-f "$portfolio/compose.yaml")
    if [[ -f "$override" ]]; then files+=(-f "$override"); fi
    docker compose "${files[@]}" -p portfolio "$@"
}
[[ -f "$portfolio/compose.yaml" && -f "$config" && -d "$portfolio/public" ]] ||
    fail "Check PORTFOLIO_DIR."
[[ ! -L "$state" ]] || fail "Unexpected symlink at $state."
if [[ -d "$state" ]]; then
    [[ $(stat -c %u "$state") == 0 ]] || fail "$state must be owned by root."
fi
install -d -m 0700 "$state"
exec 9>"$state/deploy.lock"
flock -n 9 || fail "A rollout is already in progress."
if [[ -e "$ip_file" || -L "$ip_file" ]]; then
    [[ -f "$ip_file" && ! -L "$ip_file" && $(stat -c %u "$ip_file") == 0 ]] ||
        fail "$ip_file must be a regular file owned by root."
    ip_mode=$(stat -c %a "$ip_file")
    (( (8#$ip_mode & 022) == 0 )) || fail "Only root may write $ip_file."
fi
if [[ -n ${PUBLIC_IP:-} ]]; then
    ip=$PUBLIC_IP
elif [[ -f "$ip_file" ]]; then
    mapfile -t ip_lines < "$ip_file"
    [[ ${#ip_lines[@]} == 1 ]] || fail "$ip_file must contain exactly one IPv4 address on one line."
    ip=${ip_lines[0]}
else
    fail "Set PUBLIC_IP to the VM's public IPv4 address. A successful rollout saves it to $ip_file."
fi
python3 - "$ip" <<'PY' || fail "PUBLIC_IP must be a globally routable unicast IPv4 address."
import ipaddress
import sys

try:
    ip = ipaddress.IPv4Address(sys.argv[1])
except ValueError:
    sys.exit(1)
sys.exit(0 if ip.is_global and not ip.is_multicast else 1)
PY
stage=$(mktemp -d "$state/rollout-XXXXXXXX")
for protocol in http https; do
    sed "s/_PUBLIC_IP_/$ip/g" "deploy/portfolio-$protocol.conf" > "$stage/$protocol.conf"
done
# Serve both protocols while the operator checks port 443 from outside the VM.
sed '/^    index index.html;/a\    location ^~ /.well-known/acme-challenge/ { root /var/www/acme; }' \
    "$stage/http.conf" > "$stage/dual.conf"
sed '1,/^}$/d' "$stage/https.conf" >> "$stage/dual.conf"

if [[ -f "$override" ]]; then
    cmp -s "$override" deploy/portfolio.override.yaml ||
        fail "Existing Compose override differs. Merge the required 443 and certificate mounts manually."
    if cmp -s "$config" "$stage/dual.conf"; then
        current=dual
    elif cmp -s "$config" "$stage/https.conf"; then
        current=https
    else
        fail "Unexpected HTTPS configuration. Review $config."
    fi
elif cmp -s "$config" "$stage/http.conf"; then
    current=http
elif diff -q <(tr -d '[:space:]' < "$config") <(tr -d '[:space:]' < deploy/portfolio-original.conf) >/dev/null; then
    current=portfolio
else
    fail "Unexpected portfolio configuration. Review $config before deploying."
fi
if [[ "$current" == portfolio && "$mode" != http ]]; then fail "Deploy http first."; fi
if [[ -f "$override" && "$mode" == http ]]; then fail "Use update for an existing HTTPS deployment."; fi
if [[ "$mode" == activate ]]; then
    [[ "$current" == dual ]] || fail "Run https and check public access first."
    [[ ${EXTERNAL_HTTPS_VERIFIED:-} == yes ]] ||
        fail "Check https://$ip/index-lab/api/health externally before setting EXTERNAL_HTTPS_VERIFIED=yes."
fi
gateway_id=$(gateway ps -q nginx)
[[ -n "$gateway_id" ]] || fail "Existing portfolio Nginx is not running."
gateway_image=$(docker inspect --format '{{.Image}}' "$gateway_id")
curl -fsS --max-time 10 http://127.0.0.1/portfolio/ -o /dev/null

if [[ "$mode" == http || "$mode" == update ]]; then
    docker compose config -q
    docker compose up -d --build --wait --wait-timeout 240
else
    docker compose exec -T web wget -q -O /dev/null http://127.0.0.1/index-lab/api/health
fi
if [[ "$mode" == update ]]; then mode=$current
elif [[ "$mode" == activate ]]; then mode=https
elif [[ "$mode" == https && "$current" != https ]]; then mode=dual
fi

mounts=()
if [[ "$mode" != http ]]; then
    install -d -m 0755 "$state/acme"
    install -d -m 0700 "$state/letsencrypt"
    # On initial issuance port 80 still serves the original portfolio webroot.
    if [[ "$current" == http ]]; then
        docker run --rm -v "$state/letsencrypt:/etc/letsencrypt" -v "$portfolio/public:/acme" \
            certbot/certbot:v5.11.0 certonly --non-interactive --agree-tos \
            --register-unsafely-without-email --cert-name index-lab --keep-until-expiring \
            --preferred-profile shortlived --webroot --webroot-path /acme --ip-address "$ip"
    fi
    mounts=(-v "$state/letsencrypt:/etc/letsencrypt:ro" -v "$state/acme:/var/www/acme:ro")
fi
docker run --rm "${mounts[@]}" -v "$stage/$mode.conf:/etc/nginx/conf.d/default.conf:ro" \
    "$gateway_image" nginx -t
cp -p "$config" "$stage/nginx.conf.backup"
echo "Saved portfolio configuration to $stage/nginx.conf.backup"

rollback() {
    trap - ERR INT TERM
    echo "Restoring previous portfolio gateway configuration" >&2
    cat "$stage/nginx.conf.backup" > "$config"
    if [[ "$current" == http && "$mode" == dual ]]; then
        if [[ -f "$override" ]]; then mv "$override" "$stage/failed.override.yaml"; fi
        gateway up -d --no-deps nginx
    else
        gateway exec -T nginx nginx -s reload
    fi
    exit 1
}
trap rollback ERR INT TERM
# Writing in place preserves the inode of the current single-file bind mount.
cat "$stage/$mode.conf" > "$config"
if [[ "$mode" == dual && "$current" == http ]]; then
    install -m 0644 deploy/portfolio.override.yaml "$override"
    gateway up -d --no-deps nginx
else
    gateway exec -T nginx nginx -s reload
fi
protocol=http
if [[ "$mode" != http ]]; then protocol=https; fi
verify() {
    local response_code
    # Nginx may still be draining the old configuration. A redirect or the
    # portfolio's fallback document doesn't prove that the new API is serving.
    response_code=$(
    curl --noproxy '*' -fsS --retry 8 --retry-delay 2 --retry-all-errors --max-time 10 \
        --connect-to "$ip::127.0.0.1:" "$protocol://$ip/$1" \
        -o "$stage/probe" -w '%{http_code}'
    ) || return 1
    [[ "$response_code" == 200 ]] || return 1
    if [[ -n ${2:-} ]]; then grep -Eq "$2" "$stage/probe"; fi
}
verify portfolio/
verify index-lab/ 'id="root"'
verify index-lab/api/health '"status"[[:space:]]*:[[:space:]]*"UP"'
trap - ERR INT TERM
if [[ -n ${PUBLIC_IP:-} ]]; then
    printf '%s\n' "$ip" > "$stage/public-ip"
    chmod 0600 "$stage/public-ip"
    mv -fT -- "$stage/public-ip" "$ip_file"
fi

if [[ "$mode" != http ]]; then
    install -m 0700 deploy/renew.sh "$state/renew.sh"
    install -m 0644 deploy/index-lab-renew.{service,timer} /etc/systemd/system/
    systemctl daemon-reload
    systemctl enable --now index-lab-renew.timer
    systemctl is-active index-lab-renew.timer
fi
echo "Gateway checked locally. Verify $protocol://$ip/index-lab/ from outside OCI."
