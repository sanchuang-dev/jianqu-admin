#!/usr/bin/env bash
# Only the locked TEST deployment can install the resident units or dispatch fixed checks.
set +x
set -euo pipefail
umask 077
[[ $# == 7 && "$(id -u)" == 0 && "$(uname -sm)" == 'Linux x86_64' ]]
sha="$1"; stage="$2"; operation="$3"; code="$4"; machine="$5"; pin="$6"; actor="$7"
base=/srv/bcm
dir="$base/compute"
drop=/etc/systemd/system/bcm-api.service.d/compute.conf
unit=bcm-compute-observe
socket=/run/bcm-compute/operator.sock
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$actor" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$ ]]
[[ "$stage" =~ ^/srv/bcm/incoming/\.compute\.[a-zA-Z0-9]{8}$ && "$(realpath "$stage")" == "$stage" ]]
test "$(cat "$base/.managed-by-jianqu-admin")" = sanchuang-dev/jianqu-admin:TEST
exec 9>"$base/config/deploy.lock"
flock -n 9
release="$base/releases/$sha"
node="$release/runtime/node"
probe="$release/verification/compute-resident.mjs"
test "$(realpath "$base/current")" = "$release"
test "$(realpath "/proc/$(systemctl show -p MainPID --value bcm-api.service)/exe")" = "$node"
test -f "$probe"
test ! -e /run/bcm-compute-test
echo "BCM_RESIDENT_TEST_SHA=$sha OP=$operation"
health() {
  local i
  for i in $(seq 1 35); do
    if curl -fs --max-time 2 http://127.0.0.1:18082/healthz >/dev/null; then
      if [[ "$1" == off ]] || { test -S "$socket" &&
        curl -fs --max-time 2 http://127.0.0.1:18130/compute-node/v1/ca | cmp -s - "$dir/client/ca.pem"; }; then return 0; fi
    fi
    sleep 1
  done
  return 1
}
probe_as_api() {
  runuser -u bcm-api -- env -i PATH=/usr/bin:/bin "$node" "$probe" "$1"
}
report() {
  local file=/var/lib/bcm-compute-observe/results.log
  if test -f "$file"; then
    awk '/^START /{ok=0;fail=0} /^PASS /{ok++} /^FAIL /{fail++} END{print "OBSERVATIONS pass="ok+0,"fail="fail+0}' "$file"
    tail -1 "$file" | grep -E '^(PASS|FAIL) [0-9]+ [0-9]+$' || true
  fi
  for u in bcm-compute-frps bcm-compute-nats bcm-compute-renew.timer "$unit"; do
    echo "$u $(systemctl is-active "$u" || :)"
  done
}
disable() {
  rm -f "$dir/active"
  systemctl stop "$unit" >/dev/null 2>&1 || :
  if [[ -f "$drop" ]] && grep -qxF 'Environment=COMPUTE_HOME=/srv/bcm/compute/client' "$drop"; then
    rm -f "$drop"
    systemctl daemon-reload
    systemctl restart bcm-api.service
    health off
  fi
  for u in bcm-compute-renew.timer bcm-compute-frps.service bcm-compute-nats.service; do
    if [[ -f "/etc/systemd/system/$u" ]]; then systemctl disable --now "$u"; fi
  done
}
# No active marker or registration exists during first-time installation.
# The installer first checks that all managed names and storage are absent.
abort_install() {
  [[ -d "$dir" && ! -L "$dir" ]] || return 0
  local path=/etc/systemd/system name
  for name in bcm-compute-renew.timer bcm-compute-renew.service bcm-compute-frps.service bcm-compute-nats.service; do
    if [[ -f "$path/$name" ]]; then
      systemctl disable --now "$name" >/dev/null 2>&1 || systemctl stop "$name" || :
      rm -f "$path/$name"
    fi
  done
  systemctl daemon-reload
  rm -f /var/lib/systemd/timers/stamp-bcm-compute-renew.timer
  if [[ -L /var/lib/bcm-compute-jetstream ]]; then unlink /var/lib/bcm-compute-jetstream; fi
  for name in /var/lib/private/bcm-compute-jetstream /var/lib/bcm-compute-jetstream; do
    if [[ -d "$name" && ! -L "$name" ]]; then mv -T "$name" "$name.aborted-$$"; fi
  done
  chmod 0700 "$dir"
  mv -T "$dir" "$dir.aborted-$$"
}
activate() {
  test ! -e "$drop"
  test ! -L "$drop"
  test ! -e "$dir/active"
  for port in {18130..18134} {18140..18155}; do test -z "$(ss -Hln -t "sport = :$port")"; done
  test "$(awk '/^MemAvailable:/ {print $2}' /proc/meminfo)" -ge 327680
  test "$(df -Pk "$base" | awk 'END {print $4}')" -ge 524288
  if [[ ! -e "$dir" && ! -L "$dir" ]]; then
    trap abort_install EXIT
    bash "$stage/compute-install.sh" "$stage"
    echo sanchuang-dev/jianqu-admin:TEST > "$dir/managed"
  else
    test "$(cat "$dir/managed")" = sanchuang-dev/jianqu-admin:TEST
    trap disable EXIT
    systemctl start bcm-compute-renew.service
    systemctl enable --now bcm-compute-renew.timer bcm-compute-frps.service bcm-compute-nats.service
  fi
  trap 'echo BCM_RESIDENT_ACTIVATION_ROLLBACK; disable' EXIT
  systemctl is-active --quiet bcm-compute-frps
  systemctl is-active --quiet bcm-compute-nats
  mkdir -p -m 0755 "$(dirname "$drop")"
  cat > "$drop" <<'UNIT'
[Service]
Environment=COMPUTE_HOME=/srv/bcm/compute/client
RuntimeDirectory=bcm-compute
RuntimeDirectoryMode=0700
UNIT
  chmod 0644 "$drop"
  systemctl daemon-reload
  systemctl restart bcm-api.service
  health on
  install -m 0644 /dev/null "$dir/active"
  curl -fsS --max-time 10 --resolve bcm-api.proto.3cgroup.cn:443:127.0.0.1 \
    https://bcm-api.proto.3cgroup.cn/compute-node/v1/ca | cmp -s - "$dir/client/ca.pem"
  trap - EXIT
}
if [[ "$operation" == provision || "$operation" == approve ]]; then
  [[ "$code" =~ ^[a-f0-9]{64}$ && "$machine" =~ ^PC-[A-Z0-9][A-Z0-9_-]{0,28}$ ]]
  if [[ "$operation" == provision ]]; then
    [[ "$pin" == - ]]
    if [[ ! -e "$dir/active" ]]; then activate; fi
  else
    [[ "$pin" =~ ^[0-9a-f]{64}$ ]]
  fi
fi
if [[ "$operation" == disable ]]; then
  test "$(cat "$dir/managed")" = sanchuang-dev/jianqu-admin:TEST
  disable
  echo BCM_RESIDENT_DISABLED
  exit 0
fi
test -f "$dir/active"
test -S "$socket"
health on
case "$operation" in
  provision|approve)
    printf '{"actor":"%s","name":"%s","codeHash":"%s"' "$actor" "$machine" "$code" > "$stage/request"
    if [[ "$operation" == approve ]]; then printf ',"fingerprint":"%s"' "$pin" >> "$stage/request"; fi
    echo '}' >> "$stage/request"
    trap 'rm -f "$stage/request"' EXIT
    curl --unix-socket "$socket" -fsS --max-time 10 -H 'Content-Type: application/json' \
      --data-binary "@$stage/request" http://localhost/first-node
    echo
    if [[ "$operation" == approve ]]; then probe_as_api check; fi ;;
  status) report; probe_as_api ready ;;
  inference)
    report
    probe_as_api ready
    result="$(curl --unix-socket "$socket" -fsS --max-time 18 -X POST http://localhost/inference)"
    echo "$result"
    grep -q '"ok":true' <<<"$result" ;;
  check|stress) probe_as_api "$operation" ;;
  reconnect)
    ! systemctl is-active --quiet "$unit" || exit 1
    probe_as_api ready
    systemctl restart bcm-compute-frps
    sleep 7
    probe_as_api check
    trap 'systemctl start bcm-compute-nats' EXIT
    systemctl stop bcm-compute-nats
    probe_as_api direct
    systemctl start bcm-compute-nats
    trap - EXIT
    probe_as_api check
    systemctl restart bcm-api.service
    health on
    probe_as_api check ;;
  observe)
    if ! systemctl is-active --quiet "$unit"; then
      probe_as_api check
      systemd-run --unit="$unit" --collect -p User=bcm-api -p Group=bcm-api \
        -p NoNewPrivileges=yes -p PrivateTmp=yes -p ProtectSystem=strict -p ProtectHome=yes \
        -p StateDirectory=bcm-compute-observe -p StateDirectoryMode=0700 -p UMask=0077 \
        -p RuntimeMaxSec=86700 -p MemoryMax=160M -p TasksMax=32 \
        /bin/bash -c '
          set -eu
          start=$(date +%s)
          file=/var/lib/bcm-compute-observe/results.log
          echo "START $start" >> "$file"
          for i in {0..96}; do
            wait=$((start+i*900-$(date +%s)))
            if ((wait > 0)); then sleep "$wait"; fi
            cd /srv/bcm/current
            if ./runtime/node verification/compute-resident.mjs check; then outcome=PASS; else outcome=FAIL; fi
            echo "$outcome $i $(date +%s)" >> "$file"
          done'
    fi
    report ;;
  *) exit 1 ;;
esac
health on
echo BCM_RESIDENT_TEST_PASS
