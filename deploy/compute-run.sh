#!/usr/bin/env bash
# Run the exact installed TEST controller as a transient, unprivileged Linux service.
set -euo pipefail
umask 077
[[ $# == 3 && "$(id -u)" == 0 && "$(uname -sm)" == 'Linux x86_64' ]]
sha="$1"; stage="$2"; pair_digest="$3"
base=/srv/bcm
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$pair_digest" =~ ^[0-9a-f]{64}$ ]]
[[ "$stage" =~ ^/srv/bcm/incoming/\.compute\.[a-zA-Z0-9]{8}$ && "$(realpath "$stage")" == "$stage" ]]
test "$(cat "$base/.managed-by-jianqu-admin")" = sanchuang-dev/jianqu-admin:TEST
exec 9>"$base/config/deploy.lock"
flock -n 9
release="$base/releases/$sha"
unit=bcm-compute-test
test "$(realpath "$base/current")" = "$release"
test "$(realpath "/proc/$(systemctl show -p MainPID --value bcm-api.service)/exe")" = "$release/runtime/node"
test -f "$release/verification/compute-cloud.mjs"
test -x /usr/bin/openssl
test ! -e "/run/$unit"
test ! -e "$base/compute/active"
(cd "$stage"; sha256sum -c SHA256SUMS)
for port in 18083 18084; do
  test -z "$(ss -Hln -t "sport = :$port")"
done
available="$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)"
test "$available" -ge 327680
for root in /tmp "$base"; do test "$(df -Pk "$root" | awk 'END { print $4 }')" -ge 524288; done
echo "BCM_COMPUTE_PREFLIGHT_SHA=$sha"
tools="$(mktemp -d "$base/.compute-tools.XXXXXXXX")"
cleanup() {
  rm -f -- "$tools/frps" "$tools/nats-server"
  rmdir "$tools"
}
trap cleanup EXIT
install -m 0755 "$stage/frps" "$stage/nats-server" "$tools/"
chmod 0755 "$tools"
# PrivateTmp holds all CA material, credentials, SQLite and JetStream state. Only
# an empty marker lives in RuntimeDirectory, removed by systemd even on timeout.
systemd-run --quiet --wait --pipe --collect --unit="$unit" \
  -p DynamicUser=yes -p PrivateTmp=yes -p NoNewPrivileges=yes -p ProtectSystem=strict \
  -p ProtectHome=yes -p "RuntimeDirectory=$unit" -p RuntimeDirectoryMode=0755 -p UMask=0077 \
  -p RuntimeMaxSec=510 -p TimeoutStopSec=15 -p MemoryMax=384M -p TasksMax=100 \
  -p "InaccessiblePaths=$base/config $base/data $base/backups $base/incoming" \
  /usr/bin/env -i PATH=/usr/bin:/bin HOME=/tmp TMPDIR=/tmp NODE_ENV=test \
    COMPUTE_OPENSSL=/usr/bin/openssl COMPUTE_FRPS="$tools/frps" COMPUTE_NATS="$tools/nats-server" \
    COMPUTE_HANDOFF=/tmp/bcm-handoff COMPUTE_PROTO_DIGEST="$pair_digest" \
    "$release/runtime/node" "$release/verification/compute-cloud.mjs"
test ! -e "/run/$unit/active"
echo BCM_COMPUTE_TRANSIENT_UNIT=PASS
