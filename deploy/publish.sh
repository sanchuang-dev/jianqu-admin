#!/usr/bin/env bash
# Only called by the reviewed environment-branch push job.
set -euo pipefail
[[ $# == 2 ]]
target="$1"; artifact="$2"
sha="$GITHUB_SHA"
[[ "$sha" =~ ^[0-9a-f]{40}$ && "$GITHUB_REPOSITORY" == sanchuang-dev/jianqu-admin && "$GITHUB_EVENT_NAME" == push && "$GITHUB_REF" == "refs/heads/$target" ]]
case "$target" in
  test) fingerprint='SHA256:wRPdG4mucUA07fKN1V/Fes+r38VK0zYWXZ4BYm/6Niw'; base=/srv/bcm; admin=bcm-admin.proto.3cgroup.cn; device=bcm-api.proto.3cgroup.cn; wrong=PROD ;;
  prod) fingerprint='SHA256:wes08oYjJSHXxJ5hsJu5v5VzM78UaREuitW/MAn1Uvc'; base=/www/bcm; admin=bcm-admin.3cgroup.cn; device=bcm-api.3cgroup.cn; wrong=TEST ;;
  *) exit 1 ;;
esac
for v in SSH_HOST SSH_USER SSH_PORT SSHPASS; do [[ -n "${!v:-}" ]] || { echo "::error::Missing $v"; exit 1; }; done
[[ "$SSH_HOST" =~ ^[a-zA-Z0-9.-]+$ && "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ && "$SSH_PORT" =~ ^[0-9]+$ ]]
(cd "$artifact"; sha256sum -c SHA256SUMS)
test "$(git rev-parse HEAD)" = "$sha"
bash -n deploy/activate.sh
bash -n deploy/ingress/apply.sh
case "$target" in test) vhost=deploy/ingress/proto.caddy ;; prod) vhost=deploy/ingress/baota.conf ;; esac
known="$(mktemp)"
trap 'rm -f "$known"' EXIT
ssh-keyscan -T 12 -p "$SSH_PORT" -t ed25519 "$SSH_HOST" 2>/dev/null > "$known"
test "$(ssh-keygen -lf "$known" -E sha256 | awk 'NR==1 {print $2}')" = "$fingerprint"
opts=(-o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known" -o ConnectTimeout=15 -o NumberOfPasswordPrompts=1)
remote() { sshpass -e ssh -T "${opts[@]}" -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" "$@"; }
tip() { gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/$target" --jq .object.sha; }
test "$(tip)" = "$sha"
stage="$(remote "umask 077; mktemp -d '$base/incoming/.incoming.XXXXXXXX'")"
[[ "$stage" =~ ^$base/incoming/\.incoming\.[a-zA-Z0-9]+$ ]]
# Bound only the pre-activation upload. Do not interrupt migrations or service switching.
upload=(sshpass -e scp -q "${opts[@]}" -P "$SSH_PORT")
payload=("$artifact/jianqu-admin-$sha.tar.gz" "$artifact/node")
if [[ "$target" == test ]]; then
  # Reuse only a private copy verified against this run. Activation checks both files again.
  digest=$(sha256sum "$artifact/node" | cut -d' ' -f1)
  [[ "$digest" =~ ^[0-9a-f]{64}$ ]]
  if remote "cd '$stage' && test -f '$base/current/runtime/node' && cp -- '$base/current/runtime/node' node && echo '$digest  node' | sha256sum -c - >/dev/null"; then
    echo BCM_TEST_NODE_REUSED=yes
    payload=("$artifact/jianqu-admin-$sha.tar.gz")
  else
    echo BCM_TEST_NODE_REUSED=no
    upload+=(-C)
  fi
  upload=(timeout --kill-after=15s 25m "${upload[@]}" -o ServerAliveInterval=15 -o ServerAliveCountMax=4)
fi
echo BCM_UPLOAD_STARTED=yes
if ! "${upload[@]}" "${payload[@]}" "$artifact/SHA256SUMS" deploy/activate.sh deploy/ingress/apply.sh "$vhost" "$SSH_USER@$SSH_HOST:$stage/"; then
  if [[ "$target" == test ]]; then
    remote "cd '$stage' && rm -f -- 'jianqu-admin-$sha.tar.gz' node SHA256SUMS activate.sh apply.sh proto.caddy && rmdir '$stage'" ||
      echo '::warning::Incomplete TEST upload requires cleanup'
  fi
  exit 1
fi
echo BCM_UPLOAD_COMPLETE=yes
test "$(tip)" = "$sha" || { echo 'Newer branch tip; refusing stale deployment'; exit 1; }
remote "bash '$stage/apply.sh' '$target' '$stage/$(basename "$vhost")'"
remote "bash '$stage/activate.sh' '$target' '$sha' '$stage'"
# Check actual public endpoint without ignoring TLS or following device redirects.
curl -fsS --connect-timeout 8 --max-time 20 "https://$admin/api/healthz" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{const x=JSON.parse(s);if(x.status!=="ok"||x.database!=="ready")process.exit(1)})'
curl -fsS --max-time 20 "https://$admin/build-meta.json" | node -e 'let s="";process.stdin.on("data",d=>s+=d);process.stdin.on("end",()=>{if(JSON.parse(s).sourceSha!==process.argv[1])process.exit(1)})' "$sha"
curl -fsS --max-time 20 "https://$admin/" > "$RUNNER_TEMP/bcm-index.html"
curl -fsS --max-time 20 "https://$admin/system/runtime" > "$RUNNER_TEMP/bcm-deep.html"
cmp -s "$RUNNER_TEMP/bcm-index.html" "$RUNNER_TEMP/bcm-deep.html"
asset="$(grep -oE '(src|href)="/assets/[^"]+"' "$RUNNER_TEMP/bcm-index.html" | sed -n '1{s/^[^"]*"//;s/"$//;p;}')"
test -n "$asset"
curl -fsS --max-time 20 "https://$admin$asset" -o /dev/null
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "https://$admin/api/system/runtime")" = 401
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "https://$device/api/auth/session")" = 404
test "$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "https://$admin/api/device/v1/admission")" = 404
status="$(curl -sS --max-time 15 -D "$RUNNER_TEMP/bcm-device-headers" -o "$RUNNER_TEMP/bcm-device-error" -w '%{http_code}' -H "X-Jianqu-Environment: $wrong" "https://$device/api/device/v1/admission")"
test "$status" = 409
grep -qi '^cache-control:.*no-store' "$RUNNER_TEMP/bcm-device-headers"
grep -qi '^x-request-id:' "$RUNNER_TEMP/bcm-device-headers"
node -e 'const x=JSON.parse(require("node:fs").readFileSync(process.argv[1],"utf8"));if(!JSON.stringify(x).includes("environment_mismatch"))process.exit(1)' "$RUNNER_TEMP/bcm-device-error"
# Prove the exact notification ingress reaches this environment, without creating a payment.
notify_path=/api/payments/wechat/notify
notify_headers="$RUNNER_TEMP/bcm-notify-headers"
test "$(curl -sS -I --max-time 15 -D "$notify_headers" -o /dev/null -w '%{http_code}' "https://$device$notify_path")" = 204
grep -qi "^x-jianqu-notify-probe: v1-${target^^}" "$notify_headers"
grep -qi '^cache-control:.*no-store' "$notify_headers"
test "$(curl -sS -I --max-time 15 -o /dev/null -w '%{http_code}' "https://$admin$notify_path")" = 404
notify_get="$(curl -sS --max-time 15 -o /dev/null -w '%{http_code}' "https://$device$notify_path")"
case "$target:$notify_get" in test:404|prod:405) ;; *) exit 1 ;; esac
echo BCM_PAYMENT_NOTIFY_INGRESS=PASS
if [[ "$target" == test ]]; then
  # Verify exact method/path routing without a device credential or writing data.
  sample=00000000-0000-4000-8000-000000000001
  probe() {
    local expected="$1" method="$2" path="$3" origin="$4"
    test "$(curl -sS --max-time 15 -X "$method" -H 'X-Jianqu-Environment: TEST' -o /dev/null -w '%{http_code}' "https://$origin$path")" = "$expected"
  }
  probe 401 GET /api/compute "$admin"
  probe 404 GET /api/compute "$device"
  curl -fsS --max-time 20 "https://$admin/compute" > "$RUNNER_TEMP/bcm-compute.html"
  cmp -s "$RUNNER_TEMP/bcm-index.html" "$RUNNER_TEMP/bcm-compute.html"
  echo BCM_COMPUTE_INGRESS_ISOLATION=PASS
  probe 401 GET /api/device/v1/rental-plans "$device"
  probe 401 POST /api/device/v1/rental-orders "$device"
  probe 401 GET "/api/device/v1/rental-orders/$sample" "$device"
  probe 401 POST "/api/device/v1/rental-orders/$sample/cancel" "$device"
  probe 401 POST "/api/device/v1/payment-intents/$sample/simulate" "$device"
  probe 404 POST /api/device/v1/rental-plans "$device"
  probe 404 GET "/api/device/v1/payment-intents/$sample/simulate" "$device"
  probe 404 GET /api/device/v1/rental-orders/unrecognized "$device"
  probe 404 GET /api/device/v1/rental-plans "$admin"
  echo BCM_RENT_INGRESS_ISOLATION=PASS
fi
app_ops_probe() {
  local expected="$1" method="$2" path="$3" origin="$4"
  test "$(curl -sS --max-time 15 -X "$method" -H "X-Jianqu-Environment: $target_upper" -o /dev/null -w '%{http_code}' "https://$origin$path")" = "$expected"
}
target_upper="${target^^}"
sample=00000000-0000-4000-8000-000000000001
app_ops_probe 401 GET /api/device/v1/app-ops/catalog "$device"
app_ops_probe 401 GET /api/device/v1/app-ops/distribution "$device"
app_ops_probe 401 POST /api/device/v1/app-ops/poll "$device"
app_ops_probe 401 GET "/api/device/v1/app-ops/tasks/$sample" "$device"
app_ops_probe 401 GET "/api/device/v1/app-ops/tasks/$sample/apk" "$device"
app_ops_probe 401 POST "/api/device/v1/app-ops/tasks/$sample/receipts" "$device"
app_ops_probe 404 GET /api/device/v1/app-ops/catalog "$admin"
app_ops_probe 404 GET /api/device/v1/app-ops/distribution "$admin"
app_ops_probe 404 GET /api/app-ops/apps "$device"
# Caddy rejects this method with 404; Nginx explicitly returns 405.
case "$target" in test) denied_method=404 ;; prod) denied_method=405 ;; esac
app_ops_probe "$denied_method" POST /api/device/v1/app-ops/catalog "$device"
app_ops_probe "$denied_method" POST /api/device/v1/app-ops/distribution "$device"
echo BCM_APP_OPS_INGRESS_ISOLATION=PASS
remote "rm -rf -- '$stage'"
echo "BCM_HTTPS_VERIFIED_SHA=$sha target=$target"
