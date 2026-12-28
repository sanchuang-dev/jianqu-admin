#!/usr/bin/env bash
# The same bounded executor is used on the two reviewed BCM hosts.
set -Eeuo pipefail
umask 022
[[ $# == 3 ]]
target="$1"; sha="$2"; stage="$3"
[[ "$sha" =~ ^[a-f0-9]{40}$ ]]
case "$target" in
  test) base=/srv/bcm; environment=TEST; domain=bcm-admin.proto.3cgroup.cn; device=bcm-api.proto.3cgroup.cn ;;
  prod) base=/www/bcm; environment=PROD; domain=bcm-admin.3cgroup.cn; device=bcm-api.3cgroup.cn ;;
  *) exit 1 ;;
esac
test "$(id -u)" = 0
test "$(cat "$base/.managed-by-jianqu-admin")" = "sanchuang-dev/jianqu-admin:$environment"
[[ "$stage" == "$base/incoming/.incoming."* && "$(realpath "$stage")" == "$stage" ]]
[[ -d "$stage" && ! -L "$stage" ]]
for p in config data backups releases incoming; do test -d "$base/$p" && test ! -L "$base/$p"; done
exec 9>"$base/config/deploy.lock"
flock -n 9
(cd "$stage"; sha256sum -c SHA256SUMS)
test -f "$stage/jianqu-admin-$sha.tar.gz"
test -f "$stage/node"
account=bcm-api
unit=/etc/systemd/system/bcm-api.service
if test -e "$unit"; then grep -Fxq '# managed by sanchuang-dev/jianqu-admin BCM' "$unit"; fi
if test -e "$base/current" || test -L "$base/current"; then
  test -L "$base/current"
  previous="$(realpath "$base/current")"
  [[ "$previous" =~ ^$base/releases/[a-f0-9]{40}$ ]]
  test -d "$previous"
else
  previous=
  if ss -Hln -t 'sport = :18082' | grep -q .; then echo 'API port occupied'; exit 1; fi
  test ! -e "$unit"
fi
release="$base/releases/$sha"
if test -e "$release"; then
  test -d "$release" && test ! -L "$release"
  # A prior staged attempt can be retried only with the exact same artifact.
  cmp -s "$stage/SHA256SUMS" "$release/.package-checksums"
else
  candidate="$(mktemp -d "$base/releases/.prepare.XXXXXX")"
  # Only reviewed, verified CI archives enter this directory; extract unprivileged.
  chown "$account:$account" "$candidate"
  chmod 755 "$candidate"
  runuser -u "$account" -- tar -xzf - --no-same-owner --no-same-permissions -C "$candidate" < "$stage/jianqu-admin-$sha.tar.gz"
  install -d -m 0755 "$candidate/runtime"
  install -m 0755 "$stage/node" "$candidate/runtime/node"
  chown -hR root:root "$candidate"
  chmod -R a+rX "$candidate"
  cp "$stage/SHA256SUMS" "$candidate/.package-checksums"
  printf 'BUILD_ID=%s\nHOST=127.0.0.1\n' "$sha" > "$candidate/release.env"
  if [[ "$target" == test ]]; then
    printf 'LLM_KEY_FILE=%s/llm/catalog.key\n' "$base" >> "$candidate/release.env"
  fi
  mv "$candidate" "$release"
fi
node="$release/runtime/node"
test "$("$node" --version)" = v26.13.1
"$node" -e '
  const fs=require("node:fs");
  const [p,sha]=process.argv.slice(1);
  const m=JSON.parse(fs.readFileSync(p+"/release-meta.json","utf8"));
  const a=JSON.parse(fs.readFileSync(p+"/apps/admin/dist/build-meta.json","utf8"));
  if(m.sourceSha!==sha || m.nodeVersion!==process.version || m.platform!==process.platform || m.architecture!==process.arch || JSON.stringify(m)!==JSON.stringify(a)) process.exit(1);
' "$release" "$sha"
# Once a TEST upload has an installed, verified copy, retaining the transport
# archive and the duplicate Node binary can prevent the final offline backup.
if [[ "$target" == test ]]; then
  release_upload_space() {
    local dir archive ref installed
    for dir in "$base"/incoming/.incoming.????????; do
      [[ -d "$dir" && ! -L "$dir" && "$(realpath "$dir")" == "$dir" ]] || continue
      [[ -f "$dir/node" && ! -L "$dir/node" && -f "$dir/SHA256SUMS" && ! -L "$dir/SHA256SUMS" ]] || continue
      for archive in "$dir"/jianqu-admin-*.tar.gz; do
        [[ -f "$archive" && ! -L "$archive" && "${archive##*/}" =~ ^jianqu-admin-([a-f0-9]{40})\.tar\.gz$ ]] || continue
        ref="${BASH_REMATCH[1]}"
        installed="$base/releases/$ref"
        [[ -d "$installed" && "$(realpath "$installed")" == "$installed" ]] || continue
        [[ -f "$installed/.package-checksums" && ! -L "$installed/.package-checksums" ]] || continue
        cmp -s "$dir/SHA256SUMS" "$installed/.package-checksums" || continue
        (cd "$dir" && sha256sum "jianqu-admin-$ref.tar.gz" node) | cmp -s - "$installed/.package-checksums" || continue
        cmp -s "$dir/node" "$installed/runtime/node" || continue
        "$node" -e 'const fs=require("node:fs"); const [root,ref]=process.argv.slice(1);
          for(const f of ["/release-meta.json","/apps/admin/dist/build-meta.json"]) {
            if(JSON.parse(fs.readFileSync(root+f,"utf8")).sourceSha!==ref) process.exit(1)
          }
          fs.accessSync(root+"/apps/api/dist/index.js")' "$installed" "$ref" 2>/dev/null || continue
        rm -- "$archive" "$dir/node"
        echo "BCM_TEST_UPLOAD_RECLAIMED=$ref"
      done
    done
  }
  release_upload_space
fi
# Server-side secrets never travel through Actions. Root-owned env is created in
# bootstrap; CLI receives it as environment, not as command-line secret args.
envfile="$base/config/api.env"
test -f "$envfile" && test ! -L "$envfile"
test "$(stat -c '%u:%a' "$envfile")" = 0:600
set -a
. "$envfile"
set +a
[[ "$NODE_ENV" == production && "$DEVICE_API_ENV" == "$environment" && "$DATABASE_PATH" == "$base/data/app.sqlite" && "$TRUSTED_ORIGINS" == "https://$domain" && "$PORT" == 18082 ]]
export HOST=127.0.0.1
db="$DATABASE_PATH"
cli() {
  local root="$1"; shift
  (cd "$root/apps/api"; runuser -u "$account" --preserve-environment -- "$root/runtime/node" "$@")
}
apk_verify() {
  # Pass only these public tool paths. The packaged verifier uses its own
  # temporary database, random device binding and temporary admin, never ours.
  runuser -u "$account" -- env -i PATH=/usr/bin:/bin \
    APP_OPS_BUILD_TOOLS_DIR="${APP_OPS_BUILD_TOOLS_DIR:?Configure Android Build Tools 35.0.0}" \
    APP_OPS_JAVA_PATH="${APP_OPS_JAVA_PATH:?Configure Java 17 runtime}" \
    "$node" "$release/verification/verify-release.mjs" "$release" "$@"
}
[[ "${APP_OPS_STORAGE_DIR:-$base/data/app-ops}" == "$base/data/app-ops" ]]
apk_verify --apk-only
if [[ "$target" == test ]]; then
  # Exercise the isolated control path before stopping the current service.
  runuser -u "$account" -- env -i PATH=/usr/bin:/bin "$node" "$release/verification/verify-compute.mjs"
fi
echo BCM_APP_OPS_PREFLIGHT=PASS
backup() {
  local root="$1"
  BUILD_ID="$(basename "$root")" cli "$root" dist/db-maintenance.js backup --output "$base/backups"
}
probe="$(mktemp -d "$base/data/.migration-check.XXXXXX")"
chown "$account:$account" "$probe"
cleanup_probe() { rm -rf -- "$probe"; }
trap cleanup_probe EXIT
if test -f "$db"; then
  test -n "$previous"
  snapshot="$(backup "$previous" | "$node" -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(JSON.parse(s).directory))')"
  [[ "$snapshot" == "$base/backups/backup-"* && -f "$snapshot/database.sqlite" ]]
  install -m 0600 -o "$account" -g "$account" "$snapshot/database.sqlite" "$probe/app.sqlite"
fi
if [[ "$target" == test ]]; then
  # Bootstrap only on first installation. Never replace a missing or damaged key.
  keydir="$base/llm"
  keyfile="$keydir/catalog.key"
  [[ -z "${LLM_KEY_FILE:-}" || "$LLM_KEY_FILE" == "$keyfile" ]]
  grep -Fxq "LLM_KEY_FILE=$keyfile" "$release/release.env"
  if [[ ! -e "$keydir" && ! -L "$keydir" ]]; then
    [[ -z "$previous" || ! -e "$previous/apps/api/db/migrations/0027_llm_catalog.sql" ]]
    if [[ -f "$probe/app.sqlite" ]]; then
      cli "$release" -e 'const db = new (require("node:sqlite").DatabaseSync)(process.argv[1], {readOnly:true});
        if (db.prepare("SELECT 1 FROM sqlite_master WHERE name=?").get("llm_models")) process.exit(1)' "$probe/app.sqlite"
    fi
    install -d -o root -g "$account" -m 0750 "$keydir"
    (umask 077; "$node" -e 'require("node:fs").writeFileSync(process.argv[1],require("node:crypto").randomBytes(32).toString("hex"),{flag:"wx"})' "$keyfile")
    chgrp "$account" "$keyfile"
    chmod 0440 "$keyfile"
  fi
  [[ -d "$keydir" && ! -L "$keydir" && "$(stat -c '%u:%G:%a' "$keydir")" == "0:$account:750" ]]
  [[ -f "$keyfile" && ! -L "$keyfile" && "$(stat -c '%u:%G:%a:%h' "$keyfile")" == "0:$account:440:1" ]]
  export LLM_KEY_FILE="$keyfile"
  # The inference adapter is lazy. Check its packaged dependencies before stopping the API.
  cli "$release" --input-type=module -e 'await import("./dist/llm/completions.js")'
fi
DATABASE_PATH="$probe/app.sqlite" BUILD_ID="$sha" cli "$release" dist/cli.js migrate
if [[ "$target" == test ]]; then
  DATABASE_PATH="$probe/app.sqlite" BUILD_ID="$sha" cli "$release" --input-type=module -e '
    import { loadConfig } from "./dist/config.js"
    import { credentials } from "./dist/llm/catalog.js"
    import { DatabaseSync } from "node:sqlite"
    const config = loadConfig(process.env)
    if (!config.llmKey) process.exit(1)
    const db = new DatabaseSync(config.databasePath, {readOnly:true})
    try {
      for (const row of db.prepare("SELECT id, model, base_url AS baseUrl, sealed_key AS sealedKey FROM llm_models").all()) {
        await credentials(config, row)
      }
    } catch { process.exit(1) } finally { db.close() }'
  echo BCM_LLM_REHEARSAL=PASS
fi
echo BCM_MIGRATION_REHEARSAL=PASS
cleanup_probe
trap - EXIT
# A failing rehearsal has not stopped the live service. Once writes stop, never
# restore an old DB automatically: it may discard valid payments or orders.
if test -n "$previous"; then
  if [[ "$target" == test ]]; then
    # Reserve the complete final snapshot plus temporary SQLite and runtime space.
    bytes=$(du -sb "$base/data" | awk '{print $1}')
    free=$(df -PB1 "$base/backups" | awk 'END {print $4}')
    echo "BCM_TEST_BACKUP_FREE_MIB=$((free / 1048576)) REQUIRED_MIB=$(((bytes + 1048575) / 1048576 + 512))"
    if (( free < bytes + 536870912 )); then
      echo 'Insufficient TEST backup space. Current API kept running.' >&2
      exit 1
    fi
    # Before migration the original database and current symlink are unchanged.
    restart_before_migration() {
      if [[ "$(realpath "$base/current")" == "$previous" ]] && diff -qr "$previous/apps/api/db/migrations" "$release/apps/api/db/migrations" >/dev/null; then
        systemctl start bcm-api.service &&
          curl -fsS --retry 10 --retry-connrefused --retry-delay 1 --max-time 3 http://127.0.0.1:18082/healthz 2>/dev/null |
            grep -q '"status":"ok"' || echo 'TEST restart needs operator review' >&2
      fi
    }
  fi
  systemctl stop bcm-api.service
  if test -d "$db.active-clients" && test -n "$(ls -A "$db.active-clients")"; then
    echo 'Unclosed DB clients; previous release retained, operator review required'; exit 1
  fi
  if [[ "$target" == test ]]; then trap restart_before_migration EXIT; fi
  final_snapshot="$(backup "$previous" | "$node" -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>console.log(JSON.parse(s).directory))')"
  [[ "$final_snapshot" == "$base/backups/backup-"* && -f "$final_snapshot/database.sqlite" ]]
  BUILD_ID="$sha" cli "$release" "$release/verification/app-ops-assets.mjs" backup "$release" "$final_snapshot"
  BUILD_ID="$sha" cli "$release" "$release/verification/app-ops-assets.mjs" verify "$release" "$final_snapshot"
  if [[ "$target" == test ]]; then trap - EXIT; fi
  echo BCM_FINAL_BACKUP=PASS
fi
BUILD_ID="$sha" cli "$release" dist/cli.js migrate
if test ! -e "$unit"; then
  cat > "$unit" <<UNIT
# managed by sanchuang-dev/jianqu-admin BCM
[Unit]
Description=BCM API
After=network-online.target
Wants=network-online.target
[Service]
Type=simple
User=bcm-api
Group=bcm-api
WorkingDirectory=$base/current/apps/api
EnvironmentFile=$base/config/api.env
EnvironmentFile=$base/current/release.env
ExecStart=$base/current/runtime/node dist/index.js
Restart=on-failure
RestartSec=3
TimeoutStopSec=25
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
[Install]
WantedBy=multi-user.target
UNIT
  chmod 644 "$unit"
  systemctl daemon-reload
fi
switch_to() {
  local root="$1"
  ln -s "$root" "$base/.current-$sha-$$"
  mv -Tf "$base/.current-$sha-$$" "$base/current"
}
health() {
  local i
  for i in $(seq 1 30); do
    if systemctl is-active --quiet bcm-api.service && curl -fsS --max-time 3 http://127.0.0.1:18082/healthz | "$node" -e 'let s="";process.stdin.on("data",x=>s+=x);process.stdin.on("end",()=>{try{const x=JSON.parse(s);if(x.status!=="ok"||x.database!=="ready")process.exit(1)}catch{process.exit(1)}})' 2>/dev/null; then
      return 0
    fi
    sleep 1
  done
  return 1
}
switch_to "$release"
systemctl enable bcm-api.service >/dev/null 2>&1
if ! systemctl restart bcm-api.service || ! health; then
  systemctl stop bcm-api.service
  if test -n "$previous" && diff -qr "$previous/apps/api/db/migrations" "$release/apps/api/db/migrations" >/dev/null; then
    switch_to "$previous"
    systemctl restart bcm-api.service
    health || echo 'Previous compatible release needs operator review'
  elif test -n "$previous"; then
    switch_to "$previous"
    echo 'Database may have advanced; automatic DB rollback is prohibited; service left stopped'
  fi
  exit 1
fi
pid="$(systemctl show bcm-api.service -p MainPID --value)"
[[ "$pid" =~ ^[1-9][0-9]*$ ]]
test "$(realpath "/proc/$pid/cwd")" = "$release/apps/api"
test "$(realpath "/proc/$pid/exe")" = "$node"
test "$(stat -c '%u' "/proc/$pid")" = "$(id -u "$account")"
# Check actual process binding, not merely a static file.
tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "BUILD_ID=$sha" >/dev/null
test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:18082/system/runtime)" = 401
if [[ "$target" == test ]]; then
  tr '\0' '\n' < "/proc/$pid/environ" | grep -Fx "LLM_KEY_FILE=$keyfile" >/dev/null
  test "$(curl -sS --max-time 5 -o /dev/null -w '%{http_code}' http://127.0.0.1:18082/llms)" = 401
  echo BCM_LLM_MANAGEMENT=ENABLED
fi
test "$(ss -Hln -t 'sport = :18082' | awk '{print $4}' | sort -u)" = 127.0.0.1:18082
# Prove the installed release can actually validate, upload, reject and back up
# APKs on this host without creating any live users/assets/tasks.
apk_verify --runtime
echo "BCM_RUNNING_SHA=$sha ENVIRONMENT=$environment"
echo "BCM_ADMIN_URL=https://$domain DEVICE_URL=https://$device"
