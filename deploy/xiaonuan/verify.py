"""The private app never enters the checkout, an artifact, or the build log."""
import hashlib
import json
from pathlib import Path
import sys

PIN = {
    "gateway.py": "4873a8b12358d1bb9aac1fa160f70fb43d5868b17d0e4791259a0ac171656f0c",
    "bridge.py": "82199e06d0f6cdb05ef3d6a498ed221f66ecbc24a6ed6f599df14a877d8d208c",
    "transport.py": "c48b476b38b8a367790816d92ab227c9c0d1858b88b06cfa4b24496ad31862f8",
    "transcription.py": "3668a91acfed540dc243cad67e2aedd63cf6013a774dc28266ec4d2e1aef46ca",
    "codec.py": "44666903f7490df75c18d2af56d50e4d0cef2208715889295ab0e40068b1ddee",
}

try:
    data = json.loads(sys.stdin.buffer.read(60000))
    if data.keys() != PIN.keys():
        raise ValueError()
    for filename, digest in PIN.items():
        raw = data[filename].encode("utf-8")
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError()
        Path("gateway", "app", filename).write_bytes(raw)
except Exception:
    sys.exit("Rejected gateway bundle")
print("All five gateway module digests verified")
