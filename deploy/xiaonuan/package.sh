#!/usr/bin/env bash
set -euo pipefail
cd deploy/xiaonuan
out="${RUNNER_TEMP:?}/gateway"
test -s "$out/app/gateway.py"
cp xiaonuan-gateway.service "$out/"
python3 -m pip install --quiet 'uv==0.12.6'
uv python install --no-bin --install-dir "$out/runtime" 3.11.16
py="$(find "$out/runtime" -type f -path '*/bin/python3.11' -print -quit)"
test -n "$py"
ln -s "${py#"$out/"}" "$out/python"
uv pip install --only-binary :all: --python "$py" --target "$out/app" \
    'sherpa-onnx==2.0.3' 'numpy==2.4.6' 'websockets==15.0.1'
cp -L /usr/lib/x86_64-linux-gnu/libopus.so.0 "$out/libopus.so.0"
fetch() {
  curl -fsSL --proto '=https' --proto-redir '=https' --connect-timeout 10 --max-time 60 --retry 2 "$1" -o "$out/$2"
  printf '%s  %s\n' "$3" "$out/$2" | sha256sum -c -
}
fetch https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx \
    silero.onnx 9e2449e1087496d8d4caba907f23e0bd3f78d91fa552479bb9c23ac09cbb1fd6
cp ../ingress/proto.caddy "$out/"
export XN_VAD="$out/silero.onnx" XN_OPUS="$out/libopus.so.0" PYTHONPATH="$out/app" OPENBLAS_NUM_THREADS=1
"$out/python" -B -c 'import codec, gateway, os; codec.Listener(os.environ["XN_VAD"]).close()' 2>/dev/null ||
    { echo "Native library check failed"; exit 1; }
printf '%s\n' "$GITHUB_SHA" > "$out/revision"
tar -czf "$RUNNER_TEMP/gateway.tgz" -C "$out" .
