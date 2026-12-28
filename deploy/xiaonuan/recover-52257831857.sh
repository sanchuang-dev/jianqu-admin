#!/usr/bin/env bash
# Only the failed TEST push and its exact predecessor. Never restore a database.
set -euo pipefail
root=/srv/bcm
failed=b1b4d0d5d177a5561bdaee879672d78bc77e74ef
live=dbcd06acc8ab99c2b26ca31be1f7f9f820e6f827
[[ "$(id -u)" == 0 && "$(cat "$root/.managed-by-jianqu-admin")" == sanchuang-dev/jianqu-admin:TEST ]]
for path in "$root"/{config,releases,incoming,data}; do
  [[ -d "$path" && "$(realpath "$path")" == "$path" ]]
done
exec 9<"$root/config/deploy.lock"
flock -n 9
[[ "$(realpath "$root/current")" == "$root/releases/$live" ]]
grep -Fxq '# managed by sanchuang-dev/jianqu-admin BCM' /etc/systemd/system/bcm-api.service
[[ -f "$root/data/app.sqlite" && ! -L "$root/data/app.sqlite" ]]
diff -qr "$root/current/apps/api/db/migrations" "$root/releases/$failed/apps/api/db/migrations" >/dev/null
space() { df -Pm "$root" | awk 'END {print "Free MB", $4}'; }
space
# Remove only known temporary files uploaded by the two failed attempts.
for d in "$root"/incoming/.incoming.????????; do
  [[ -d "$d" && "$(realpath "$d")" == "$d" && -f "$d/jianqu-admin-$failed.tar.gz" ]] || continue
  cmp -s "$d/SHA256SUMS" "$root/releases/$failed/.package-checksums" || continue
  rm -f -- "$d/jianqu-admin-$failed.tar.gz" "$d"/{node,SHA256SUMS,activate.sh,apply.sh,proto.caddy}
  rmdir "$d" || echo "Other staging files retained"
done
# Successful TEST builds older than dbcd06a, 1ef0218 and 0549467 only.
# Keep fixtures (including APKs), verification, DB migrations and metadata.
eligible=(
  8b959bc02247e1dc1c1639cf3d0e6fa7b80c9212
  0d247b6eb845be290ec5e7a01dc645d17a77d363
  ff98af0f83b7c63aff5a7afe35f5cd5ba1086062
  8ad3772649f3c8955a6611d2767a47660941974a
  e5dd899503bb67ef789f8000ec44e08ffccf28e3
  c28bc4a22a80f98ef2cd856d4afc9c319f1f1ea7
  2b2e4e7d097dc999997a76be562d5a4e8a6d421b
  19f084b996acbfa4e05367562db3594915afa080
  c1194508db5d24d655d63db6ce870fe1d41cd964
  8977a5e8382d22e73679fcaaf6375144ba24e811
  e92fec0e8122b8ed838e94a45ae810e8ce036bfb
  2f1b7c4839f13ee3a77f40f1d8b352846e4393d2
  73044c39a4d20362f18a7969cefab3c018275864
  22444c8b8ba7cc9df641035f85671bfd30be5e9b
)
for sha in "${eligible[@]}"; do
  d="$root/releases/$sha"
  [[ "$sha" =~ ^[a-f0-9]{40}$ && -d "$d" && "$(realpath "$d")" == "$d" ]] || continue
  [[ -f "$d/.package-checksums" && -f "$d/release-meta.json" ]] || continue
  grep -Fq "jianqu-admin-$sha.tar.gz" "$d/.package-checksums" || continue
  grep -Fq "$sha" "$d/release-meta.json" || continue
  # Mark the obsolete build incomplete so it cannot be selected on archive retry.
  mv -- "$d/.package-checksums" "$d/.retired-checksums"
  for part in "$d/runtime/node" "$d/apps/api/node_modules" "$d/apps/admin/dist" "$d/apps/api/dist"; do
    [[ -e "$part" && "$(realpath "$part")" == "$part" ]] || continue
    protected=$(find "$part" -xdev \( -iname '*.apk' -o -iname '*.db*' -o -iname '*.sqlite*' -o -iname '*backup*' \) -print -quit)
    [[ -z "$protected" ]] || continue
    rm -rf --one-file-system -- "$part"
  done
  echo "Retired TEST build $sha"
done
space
if ! systemctl is-active --quiet bcm-api.service; then
  [[ "$(systemctl show bcm-api.service -p ActiveState --value)" == inactive ]]
  [[ ! -d "$root/data/app.sqlite.active-clients" || -z "$(ls -A "$root/data/app.sqlite.active-clients")" ]]
  systemctl start bcm-api.service
fi
for _ in {1..30}; do
  if curl -fsS --max-time 3 http://127.0.0.1:18082/healthz 2>/dev/null | grep -q '"status":"ok"'; then
    pid=$(systemctl show bcm-api.service -p MainPID --value)
    test "$(realpath "/proc/$pid/cwd")" = "$root/releases/$live/apps/api"
    echo "Restored TEST API $live"
    du -sm "$root/data" | awk '{print "Data MB", $1}'
    exit 0
  fi
  sleep 1
done
exit 1
