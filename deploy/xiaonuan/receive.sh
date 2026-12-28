#!/usr/bin/env bash
set -euo pipefail
umask 077
needle="sealed-$GITHUB_RUN_ID-$GITHUB_RUN_ATTEMPT"
artifact=
cd "${RUNNER_TEMP:?}"
trap 'rm -f -- identity payload.zip' EXIT
for _ in {1..80}; do
  artifact=$(gh api "repos/$GITHUB_REPOSITORY/actions/artifacts?name=$needle" |
    jq -r --arg sha "$GITHUB_SHA" --arg name "$needle" '
      [.artifacts[] | select(.name == $name and .workflow_run.head_sha == $sha and
      .workflow_run.head_branch == "test" and .expired == false)] | first | .id // empty')
  if [[ -n "$artifact" ]]; then break; fi
  sleep 6
done
[[ "$artifact" =~ ^[0-9]+$ ]] || { echo "No sealed payload for this attempt"; exit 1; }
gh api "repos/$GITHUB_REPOSITORY/actions/artifacts/$artifact/zip" > payload.zip
mkdir -p gateway/app
# Consume a bounded JSON mapping, never expand paths or commands supplied by a sender.
unzip -p payload.zip source.age | age --decrypt -i identity | python3 "$GITHUB_WORKSPACE/deploy/xiaonuan/verify.py"
