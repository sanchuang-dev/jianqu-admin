#!/usr/bin/env bash
set +x
set -euo pipefail
umask 077
[[ "$GITHUB_REF" == refs/heads/test && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_REPOSITORY" == sanchuang-dev/jianqu-admin && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
for name in SSH_HOST SSH_USER SSH_PORT SSHPASS; do
  if [[ -z "${!name:-}" ]]; then echo 'Proto credentials unavailable to this repository' >&2; exit 1; fi
done
[[ "$OPERATION" =~ ^(install|status|disable|recover-52257831857)$ && "$SSH_PORT" =~ ^[0-9]+$ ]]
[[ "$SSH_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ && -n "$SSHPASS" ]]
known="$RUNNER_TEMP/known_hosts"
ssh-keyscan -T 12 -p "$SSH_PORT" -t ed25519 "$SSH_HOST" 2>/dev/null > "$known"
test "$(ssh-keygen -lf "$known" -E sha256 | awk '{print $2}')" = 'SHA256:wRPdG4mucUA07fKN1V/Fes+r38VK0zYWXZ4BYm/6Niw'
remote() {
  sshpass -e ssh -T -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known" -o GlobalKnownHostsFile=/dev/null \
    -o ConnectTimeout=15 -o NumberOfPasswordPrompts=1 -o ServerAliveInterval=15 -o ServerAliveCountMax=3 \
    -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" "$@"
}
if [[ "$OPERATION" == recover-52257831857 ]]; then
  remote 'bash -s' < deploy/xiaonuan/recover-52257831857.sh
  curl -fsS --max-time 15 https://bcm-admin.proto.3cgroup.cn/api/healthz |
    jq -e '.status == "ok" and .database == "ready"' >/dev/null
  echo BCM_TEST_API_RECOVERED=yes
  exit 0
fi
stage=-
hash=-
if [[ "$OPERATION" == install ]]; then
  bundle="$RUNNER_TEMP/gateway.tgz"
  hash=$(sha256sum "$bundle" | cut -d' ' -f1)
  stage=$(remote 'umask 077; mktemp /var/tmp/xn-voice.XXXXXXXXXX')
  [[ "$stage" =~ ^/var/tmp/xn-voice\.[a-zA-Z0-9]{10}$ ]]
  trap 'remote "rm -f -- $stage" || true' EXIT
  remote "cat > $stage" < "$bundle"
fi
remote "bash -s -- $OPERATION $GITHUB_SHA $stage $hash" < deploy/xiaonuan/host.sh
if [[ "$OPERATION" == install ]]; then
  url=https://bcm-api.proto.3cgroup.cn/api/device/v1/xiaonuan/ws
  status=$(curl -sS --http1.1 --max-time 15 -w '%{http_code}' -o /dev/null -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' "$url")
  test "$status" = 403
  test "$(curl -sS --max-time 15 -w '%{http_code}' -o /dev/null "$url")" = 404
  echo "Verified TLS, unauthenticated upgrade denied and ordinary GET closed"
fi
