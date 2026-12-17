"""Download the ONNX models into ``models/``. Pinned and checksummed; stdlib only."""

import hashlib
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


def main() -> None:
    for folder, (repo, revision, files) in MODELS.items():
        for remote, checksum in files.items():
            path = TARGET / folder / ("model.onnx" if remote.endswith(".onnx") else remote)
            if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == checksum:
                continue
            with urllib.request.urlopen(f"https://huggingface.co/{repo}/resolve/{revision}/{remote}") as response:
                data = response.read()
            if hashlib.sha256(data).hexdigest() != checksum:
                raise SystemExit(f"Checksum mismatch for {repo}/{remote}")
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_bytes(data)
            print(f"{path.relative_to(TARGET.parent)}: {len(data) / 1e6:.0f} MB")


if __name__ == "__main__":
    main()
