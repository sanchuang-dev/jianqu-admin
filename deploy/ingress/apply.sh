#!/usr/bin/env bash
# Apply only the BCM-owned vhost, never regenerate the shared server config.
set -euo pipefail
[[ $# == 2 && "$(id -u)" == 0 ]]
target="$1"; source="$2"
case "$target" in
  test) base=/srv/bcm; site=/etc/caddy/bcm.caddy; env=TEST ;;
  prod) base=/www/bcm; site=/www/server/panel/vhost/nginx/bcm-admin.3cgroup.cn.conf; env=PROD ;;
  *) exit 1 ;;
esac
test "$(cat "$base/.managed-by-jianqu-admin")" = "sanchuang-dev/jianqu-admin:$env"
test -f "$source" && test -f "$site" && test ! -L "$site"
grep -Fxq '# managed by sanchuang-dev/jianqu-admin BCM' "$source"
grep -Fxq '# managed by sanchuang-dev/jianqu-admin BCM' "$site"
exec 8>"$base/config/ingress.lock"
flock -n 8
if [[ "$target" == test ]]; then
  # The initial import was installed with a validated, non-overwriting edit.
  # If another application replaces the shared Caddyfile, stop rather than
  # silently taking ownership of shared configuration.
  grep -Fxq 'import /etc/caddy/bcm.caddy' /etc/caddy/Caddyfile
  validate() { caddy validate --config /etc/caddy/Caddyfile --adapter caddyfile >/dev/null 2>&1; }
  reload() { systemctl reload caddy; }
else
  nginx=/www/server/nginx/sbin/nginx
  validate() { "$nginx" -t >/dev/null 2>&1; }
  reload() { "$nginx" -s reload >/dev/null 2>&1; }
fi
validate
if cmp -s "$source" "$site"; then echo BCM_INGRESS_UNCHANGED=yes; exit 0; fi
backup="$(mktemp "$base/config/ingress-before.XXXXXX")"
cp -p "$site" "$backup"
chmod 600 "$backup"
candidate="$(mktemp "$(dirname "$site")/.bcm-candidate.XXXXXX")"
trap 'rm -f "$candidate"' EXIT
install -m 0644 "$source" "$candidate"
cmp -s "$site" "$backup"
mv -f "$candidate" "$site"
if ! validate || ! reload; then
  install -m 0644 "$backup" "$site"
  validate && reload
  echo 'BCM ingress failed; previous vhost restored'; exit 1
fi
echo BCM_INGRESS_UPDATED=yes
