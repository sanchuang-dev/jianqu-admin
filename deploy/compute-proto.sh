#!/usr/bin/env bash
# Actions runner only. Both TEST workflows use the same promotion, transport and ingress checks.
set +x
set -euo pipefail
umask 077
[[ ($# == 1 || ($# == 2 && $2 == resident)) && ($1 == prepare || $1 == verify) ]]
[[ "$GITHUB_REPOSITORY" == sanchuang-dev/jianqu-admin && "$GITHUB_EVENT_NAME" == workflow_dispatch ]]
[[ "$GITHUB_REF" == refs/heads/test && "$GITHUB_SHA" =~ ^[0-9a-f]{40}$ ]]
[[ "$(uname -sm)" == 'Linux x86_64' ]]
sha="$GITHUB_SHA"
test "$(git rev-parse HEAD)" = "$sha"
script=compute-run.sh
operation=trial
if [[ "${2:-}" == resident ]]; then
  script=compute-host.sh
  input() { jq -er --arg key "$1" '.inputs[$key] // "" | if . == "" then "-" else . end' "$GITHUB_EVENT_PATH"; }
  operation="$(input operation)"
  code="$(input code_hash)"; machine="$(input node_name)"; pin="$(input fingerprint)"
  [[ "$GITHUB_ACTOR" =~ ^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}$ ]]
  case "$operation" in
    provision|approve)
      [[ "$machine" =~ ^PC-[A-Z0-9][A-Z0-9_-]{0,28}$ && "$code" =~ ^[a-f0-9]{64}$ ]]
      if [[ "$operation" == approve ]]; then [[ "$pin" =~ ^[a-f0-9]{64}$ ]]; else test "$pin" = -; fi ;;
    status|inference|check|stress|reconnect|observe|disable) [[ "$code" == - && "$machine" == - && "$pin" == - ]] ;;
    *) exit 1 ;;
  esac
  args="$operation $code $machine $pin $GITHUB_ACTOR"
else
  pair_digest="$(jq -er '.inputs.pair_digest | strings | select(length == 64 and test("^[0-9a-f]+$"))' "$GITHUB_EVENT_PATH")"
  [[ "$pair_digest" =~ ^[0-9a-f]{64}$ ]]
  args="$pair_digest"
fi

admin=https://bcm-admin.proto.3cgroup.cn
device=https://bcm-api.proto.3cgroup.cn
bundle="${RUNNER_TEMP:?}/compute-proto"
current_test() {
  test "$(gh api "repos/$GITHUB_REPOSITORY/git/ref/heads/test" --jq .object.sha)" = "$sha" ||
    { echo 'Refusing stale TEST revision' >&2; return 1; }
}
check_admin() {
  curl -fsS --connect-timeout 8 --max-time 20 "$admin/build-meta.json" |
    jq -e --arg sha "$sha" '.sourceSha == $sha' >/dev/null || return 1
  curl -fsS --connect-timeout 8 --max-time 20 "$admin/api/healthz" |
    jq -e '.status == "ok" and .database == "ready"' >/dev/null
}
check_closed() {
  local path="$1" status
  shift
  status="$(curl -sS --http1.1 --connect-timeout 8 --max-time 15 -o /dev/null -w '%{http_code}' "$@" "$device$path")" || return 1
  [[ "$status" == 404 ]] || { echo "Unexpected device response $status on $path" >&2; return 1; }
}
check_site() {
  local failed=0
  check_closed /compute-node/v1/trial -X POST -H 'Content-Type: application/json' --data '{}' || failed=1
  check_closed '/~!frp' -H 'Connection: Upgrade' -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' || failed=1
  check_admin || { echo 'Proto build or API health check failed' >&2; failed=1; }
  return "$failed"
}

current_test
if [[ "$1" == prepare ]]; then
  for actor in "$GITHUB_ACTOR" "$GITHUB_TRIGGERING_ACTOR"; do
    test "$(gh api "repos/$GITHUB_REPOSITORY/collaborators/$actor/permission" --jq .permission)" = admin
  done
  gh api "repos/$GITHUB_REPOSITORY/commits/$sha/pulls" |
    jq -e --arg sha "$sha" --arg repo "$GITHUB_REPOSITORY" '
      any(.[]; .base.ref == "test" and .head.ref == "dev" and .head.repo.full_name == $repo
        and .merged_at != null and .merge_commit_sha == $sha)' >/dev/null
  check_site
  mkdir -m 700 "$bundle"
  cp "deploy/$script" "$bundle/"
  if [[ "$operation" == provision ]]; then cp deploy/compute-install.sh "$bundle/"; fi
  cd "$bundle"
  if [[ "$operation" != provision && "$operation" != trial ]]; then
    sha256sum "$script" > SHA256SUMS
    exit 0
  fi
  extract_binary() {
    local url="$1" digest="$2" member="$3" output="$4"
    curl -fsSL --proto '=https' --proto-redir '=https' --retry 2 --connect-timeout 10 --max-time 90 "$url" -o archive.tar.gz
    printf '%s  archive.tar.gz\n' "$digest" | sha256sum -c -
    tar -xOzf archive.tar.gz -- "$member" > "$output"
    rm -f archive.tar.gz
    test -s "$output"
    chmod 700 "$output"
  }
  extract_binary https://github.com/fatedier/frp/releases/download/v0.72.1/frp_0.72.1_linux_amd64.tar.gz \
    2cd1ea94ad059d457d52a74a5346fa7807ed196187405e834f5547df20ee4394 frp_0.72.1_linux_amd64/frps frps
  extract_binary https://github.com/nats-io/nats-server/releases/download/v2.15.4/nats-server-v2.15.4-linux-amd64.tar.gz \
    f18e89a0646174fef4eae3ba9f6e8bec96f277657f089f1c2e6b51d3f37b9d85 nats-server-v2.15.4-linux-amd64/nats-server nats-server
  sha256sum frps nats-server *.sh > SHA256SUMS
  exit 0
fi

for v in SSH_HOST SSH_USER SSH_PORT SSHPASS; do [[ -n "${!v:-}" ]] || { echo "Missing $v" >&2; exit 1; }; done
[[ "$SSH_HOST" =~ ^[a-zA-Z0-9][a-zA-Z0-9.-]*$ && "$SSH_USER" =~ ^[a-z_][a-z0-9_-]*$ && "$SSH_PORT" =~ ^[0-9]+$ ]]
(cd "$bundle" && sha256sum -c SHA256SUMS)
manifest_sha="$(sha256sum "$bundle/SHA256SUMS" | cut -d' ' -f1)"
known="$bundle/known_hosts"
fingerprint='SHA256:wRPdG4mucUA07fKN1V/Fes+r38VK0zYWXZ4BYm/6Niw'
ssh-keyscan -T 12 -p "$SSH_PORT" -t ed25519 "$SSH_HOST" 2>/dev/null > "$known"
test "$(ssh-keygen -lf "$known" -E sha256 | awk '{print $2}')" = "$fingerprint"
opts=(-o StrictHostKeyChecking=yes -o UserKnownHostsFile="$known" -o GlobalKnownHostsFile=/dev/null
  -o ConnectTimeout=15 -o NumberOfPasswordPrompts=1 -o ServerAliveInterval=15 -o ServerAliveCountMax=3)
remote() { sshpass -e ssh -T "${opts[@]}" -p "$SSH_PORT" "$SSH_USER@$SSH_HOST" "$@"; }

# Only touch this upload. A directory lock prevents an interrupted SSH session
# from deleting files while the remote trial is still using them.
stage=
cleanup() {
  local status="$?"
  trap - EXIT
  if [[ "$stage" =~ ^/srv/bcm/incoming/\.compute\.[a-zA-Z0-9]{8}$ ]]; then
    remote "set -eu; test -e '$stage' || exit 0
      test \"\$(realpath '$stage')\" = '$stage'
      cd '$stage'; exec 7<.; flock -n 7
      rm -f -- frps nats-server SHA256SUMS compute-run.sh compute-install.sh compute-host.sh
      rmdir '$stage'" || { echo 'Proto upload cleanup requires verification' >&2; status=1; }
  fi
  rm -f -- "$known"
  exit "$status"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
stage="$(remote "set -eu; umask 077
  test \"\$(cat /srv/bcm/.managed-by-jianqu-admin)\" = sanchuang-dev/jianqu-admin:TEST
  test \"\$(realpath /srv/bcm/incoming)\" = /srv/bcm/incoming
  test \"\$(realpath /srv/bcm/current)\" = '/srv/bcm/releases/$sha'
  mktemp -d /srv/bcm/incoming/.compute.XXXXXXXX")"
[[ "$stage" =~ ^/srv/bcm/incoming/\.compute\.[a-zA-Z0-9]{8}$ ]]
files=("$bundle/SHA256SUMS" "$bundle/$script")
if [[ "$operation" == trial || "$operation" == provision ]]; then files+=("$bundle/frps" "$bundle/nats-server"); fi
if [[ "$operation" == provision ]]; then files+=("$bundle/compute-install.sh"); fi
timeout 150 sshpass -e scp -q "${opts[@]}" -P "$SSH_PORT" "${files[@]}" "$SSH_USER@$SSH_HOST:$stage/"
current_test
result=0
remote "set -eu; cd '$stage'; exec 7<.; flock -n 7
  echo '$manifest_sha  SHA256SUMS' | sha256sum --status -c -
  sha256sum --status -c SHA256SUMS
  exec bash '$stage/$script' '$sha' '$stage' $args" || result=$?
check_site || result=1
[[ "$result" == 0 ]] || exit "$result"
echo "BCM_COMPUTE_PROTO_VERIFIED_SHA=$sha OP=$operation"
