#!/usr/bin/env bash
set +x
set -euo pipefail
umask 022
[[ "$1" =~ ^(status|install|disable)$ && "$2" =~ ^[a-f0-9]{40}$ && "$(id -u)" == 0 ]]
[[ "$(uname -sm)" == "Linux x86_64" ]]
root=/opt/xiaonuan-test
site=/etc/caddy/bcm.caddy
unit=xiaonuan-gateway.service
target=/etc/systemd/system/$unit
test -d /srv/bcm/current
test -f "$site"
grep -q '^bcm-api.proto.3cgroup.cn {' "$site"
systemctl is-active bcm-api.service caddy.service
test "$(ss -Hln -t 'sport = :18082' | awk '{print $4}' | sort -u)" = 127.0.0.1:18082
probe_api() { curl -fsS --max-time 5 http://127.0.0.1:18082/healthz | grep -q '"status":"ok"'; }
probe_api
sha256sum "$site"
if [[ "$1" == status ]]; then
  getconf GNU_LIBC_VERSION
  df -Pm /opt | tail -1 | awk '{print "Free MB", $4}'
  if ss -H -ltn 'sport = :18461' | grep -q .; then echo 'port in use'; else echo 'port available'; fi
  if systemctl is-active --quiet "$unit"; then
    head -1 "$root/current/revision"
    systemctl show "$unit" -p MemoryCurrent -p NRestarts
  else echo 'gateway inactive'; fi
  exit
fi
exec 9>/run/lock/xiaonuan-gateway.lock
flock -n 9
if [[ "$1" == disable ]]; then
  cmp "$root/current/xiaonuan-gateway.service" "$target"
  systemctl disable --now "$unit"
  test ! -e /run/xiaonuan-gateway/active
  exit
fi
[[ "$3" =~ ^/var/tmp/xn-voice\.[A-Za-z0-9]{10}$ && "$4" =~ ^[0-9a-f]{64}$ ]]
printf '%s  %s\n' "$4" "$3" | sha256sum -c -
test "$(df -Pm /opt | tail -1 | awk '{print $4}')" -gt 1024
base=8d35683b4f6584ba715562a7ff0daf5081f0829f43b5928bc7210455b44e481f
new=41b5416a9c2716eb0661662160ed2a22d3f6ecd96b689672cb73e91c078ffa33
before=$(sha256sum "$site" | cut -d' ' -f1)
[[ "$before" == "$base" || "$before" == "$new" ]] || { echo "Ingress drift. Nothing changed."; exit 1; }
if [[ ! -e "$root/current" ]]; then
  test ! -e "$target"
  test -z "$(ss -H -ltn 'sport = :18461')"
else
  cmp "$target" "$root/current/xiaonuan-gateway.service"
fi
install -d -m 755 "$root"
dest=$(mktemp -d "$root/$2.XXXXXX")
tar --no-same-owner -xzf "$3" -C "$dest"
chmod -R a+rX,go-w "$dest"
test "$(cat "$dest/revision")" = "$2"
printf '%s  %s\n' "$new" "$dest/proto.caddy" | sha256sum -c -
# Verify the native libraries as an unprivileged user before switching.
runuser -u nobody -- env OPENBLAS_NUM_THREADS=1 XN_OPUS="$dest/libopus.so.0" PYTHONPATH="$dest/app" \
  "$dest/python" -B -c 'import codec, gateway,sys; codec.Listener(sys.argv[1]).close()' "$dest/silero.onnx" 2>/dev/null || { echo "Native library check failed"; exit 1; }
old=$(readlink "$root/current" || true)
was_active=0
if systemctl is-active -q "$unit"; then was_active=1; fi
install -m 0600 "$site" "$dest/previous.caddy"
rollback() {
  set +e
  systemctl stop "$unit"
  if [[ -n "$old" ]]; then
    ln -sfn "$old" "$root/current"
    install -m 644 "$old/xiaonuan-gateway.service" "$target"
    systemctl daemon-reload
    if ((was_active)); then systemctl restart "$unit"; fi
  else
    systemctl disable "$unit"
    rm -f "$root/current" "$target"
    systemctl daemon-reload
  fi
  if [[ "$before" == "$base" && "$(sha256sum "$site" | cut -d' ' -f1)" == "$new" ]]; then
    install -m 0644 "$dest/previous.caddy" "$site"
    systemctl reload caddy
  fi
  echo 'Gateway activation failed, attempted rollback'
  exit 1
}
trap rollback ERR
ln -sfn "$dest" "$root/current"
install -m 644 "$dest/xiaonuan-gateway.service" "$target"
systemctl daemon-reload
systemctl restart "$unit"
probe() {
  curl -sS --http1.1 --max-time 5 -o /dev/null -w '%{http_code}' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$1/api/device/v1/xiaonuan/ws"
}
for _ in {1..12}; do
  if [[ "$(probe http://127.0.0.1:18461 2>/dev/null)" == 403 ]]; then break; fi
  sleep 1
done
systemctl is-active "$unit"
test "$(probe http://127.0.0.1:18461)" = 403
test "$(sha256sum "$site" | cut -d' ' -f1)" = "$before"
if [[ "$before" == "$base" ]]; then
  install -m 644 "$dest/proto.caddy" "$site.new"
  mv "$site.new" "$site"
  caddy validate --config /etc/caddy/Caddyfile >/dev/null 2>&1
  systemctl reload caddy
fi
sleep 2
test "$(probe https://bcm-api.proto.3cgroup.cn)" = 403
probe_api
systemctl enable "$unit"
systemctl show "$unit" -p MemoryCurrent -p NRestarts
trap - ERR
echo "TEST gateway ready $2"
