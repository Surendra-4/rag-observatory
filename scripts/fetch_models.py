"""Download the ONNX models into ``models/``. Pinned and checksummed; stdlib only.

CI and the hosted build run this, so hiccups upstream are waited out, for about two minutes in all.
"""

import hashlib
import http.client
import itertools
import time
import urllib.error
import urllib.request
from pathlib import Path

TARGET = Path(__file__).resolve().parent.parent / "models"
MODELS = {
    "embedder": ("sentence-transformers/all-MiniLM-L6-v2", "1110a243fdf4706b3f48f1d95db1a4f5529b4d41", {
        "onnx/model.onnx": "6fd5d72fe4589f189f8ebc006442dbb529bb7ce38f8082112682524616046452",
        "tokenizer.json": "be50c3628f2bf5bb5e3a7f17b1f74611b2561a3a27eeab05e5aa30f411572037",
    }),
    "reranker": ("cross-encoder/ms-marco-MiniLM-L6-v2", "233902d25c440f23af6f7d6e94d2946bac0bee0a", {
        # 8-bit weights: a quarter of the size, to stay under Vercel's function limit.
        "onnx/model_quint8_avx2.onnx": "c80a8b34256ea453093d612e3ac48d3d965a0c0a48c7906709af8b8e28461bf9",
        "tokenizer.json": "d241a60d5e8f04cc1b2b3e9ef7a4921b27bf526d9f6050ab90f9267a1f9e5c66",
    }),
}
TIMEOUT = 20  # seconds a connection may stay silent
GIVE_UP_AFTER = 120  # seconds the run has lost to failed tries and waits; a slow try that works costs nothing
MAX_RETRY_AFTER = 30  # seconds; a server may ask for any number


def fetch(url: str, checksum: str, lost: float) -> tuple[bytes, float]:
    """Return the file at ``url`` and the seconds ``lost`` so far. After a failure that can pass, wait and try again."""
    for attempt in itertools.count(1):
        started = time.monotonic()
        wait = 2 ** attempt
        try:
            with urllib.request.urlopen(url, timeout=TIMEOUT) as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() == checksum:
                return data, lost
            failure = f"checksum mismatch, {len(data)} bytes received"
        except urllib.error.HTTPError as error:
            failure = str(error)
            if error.code < 500 and error.code not in (408, 429):
                break  # the pin is wrong or the file is gone
            asked = (error.headers or {}).get("Retry-After", "")
            if asked.isdecimal():  # it may also be a date
                wait = max(wait, min(int(asked), MAX_RETRY_AFTER))
        except (OSError, http.client.HTTPException) as error:  # no connection, a stall, a body cut short
            failure = repr(error)
        lost += time.monotonic() - started + wait
        if lost > GIVE_UP_AFTER:
            break
        print(f"{url}: {failure} (try {attempt}, next in {wait} s)", flush=True)
        time.sleep(wait)
    raise SystemExit(f"{url}: {failure} (gave up after try {attempt})")


def main() -> None:
    lost = 0.0
    for folder, (repo, revision, files) in MODELS.items():
        for remote, checksum in files.items():
            path = TARGET / folder / ("model.onnx" if remote.endswith(".onnx") else remote)
            if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == checksum:
                continue
            data, lost = fetch(f"https://huggingface.co/{repo}/resolve/{revision}/{remote}", checksum, lost)
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            print(f"{path.relative_to(TARGET.parent)}: {len(data) / 1e6:.0f} MB", flush=True)


if __name__ == "__main__":
    main()
