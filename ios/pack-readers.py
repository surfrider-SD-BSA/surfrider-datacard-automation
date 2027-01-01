"""Puts the handwriting readers' files into the app: readers/glm (not in git).

2.8 GB, and 1.8 after ios/make-eyes.py.

    out/venv-vlm/bin/python ios/pack-readers.py MODELS FIXED [OUT]

MODELS is the folder with the trained add-ons (trocr-glmNAME-h0/lora). FIXED is the
question, brightness table and word pieces the pictures' test tool writes (fixed.json).
The model is the published GLM-OCR (MIT), from the Hugging Face cache, without the one
layer it does not use when reading. The add-ons are kept in 16 bits, as tested.
Run ios/make-eyes.py on the model.safetensors this writes, for the Neural Engine.
"""

import json
import shutil
import sys
from pathlib import Path

import torch
from safetensors import safe_open
from safetensors.torch import save_file

NAMES = ["more", "count", "full", "hard", "crowd", "bigrow", "marks", "clean", "crowdf", "newrows"]
GLM = ".cache/huggingface/hub/models--zai-org--GLM-OCR/snapshots/*/model.safetensors"
UNUSED = "language_model.layers.16."
PT = {"format": "pt"}

models, fixed = map(Path, sys.argv[1:3])
readers = Path(__file__).parent / "SurfriderDataCards/readers/glm"
out = Path(sys.argv[3]) if len(sys.argv) > 3 else readers
out.mkdir(parents=True, exist_ok=True)

# A safetensors file is not a dict: it has to be asked for its keys.
with safe_open(next(Path.home().glob(GLM)), "pt") as f:
    keys = [k for k in list(f.keys()) if UNUSED not in k]
    save_file({k: f.get_tensor(k) for k in keys}, out / "model.safetensors", PT)
shutil.copy(fixed, out / "fixed.json")

for name in NAMES:
    lora = models / f"trocr-glm{name}-h0/lora"
    (out / name).mkdir(exist_ok=True)
    with safe_open(lora / "adapter_model.safetensors", "pt") as f:
        small = {k: f.get_tensor(k).to(torch.float16) for k in list(f.keys())}
    save_file(small, out / name / "adapter_model.safetensors", PT)
    config = json.loads((lora / "adapter_config.json").read_text())
    kept = {k: config[k] for k in ("r", "lora_alpha")}
    (out / name / "adapter_config.json").write_text(json.dumps(kept))

size = sum(p.stat().st_size for p in out.rglob("*") if p.is_file())
print(f"{size / 1e9:.2f} GB in {out}")
