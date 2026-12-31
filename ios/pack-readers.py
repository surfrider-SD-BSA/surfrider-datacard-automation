"""Puts the handwriting readers' files into the app: ios/SurfriderDataCards/readers/glm (2.8 GB, not in git).

    out/venv-vlm/bin/python ios/pack-readers.py MODELS FIXED [OUT]

MODELS is the folder with the trained add-ons (trocr-glmNAME-h0/lora, scripts of 2026), FIXED the question, brightness
table and word pieces the pictures' test tool writes (fixed.json). The model is the published GLM-OCR (MIT), from the
Hugging Face cache, without the one layer it does not use when reading; the add-ons are kept in 16 bits, as tested.
"""
import json, shutil, sys
from pathlib import Path

import torch
from safetensors import safe_open
from safetensors.torch import save_file

NAMES = "more count full hard crowd bigrow marks clean crowdf".split()
models, fixed = map(Path, sys.argv[1:3])
out = Path(sys.argv[3]) if len(sys.argv) > 3 else Path(__file__).parent / "SurfriderDataCards/readers/glm"
out.mkdir(parents=True, exist_ok=True)

base = next(Path.home().glob(".cache/huggingface/hub/models--zai-org--GLM-OCR/snapshots/*/model.safetensors"))
with safe_open(base, "pt") as f:
    save_file({k: f.get_tensor(k) for k in f.keys() if "language_model.layers.16." not in k}, out / "model.safetensors", {"format": "pt"})
shutil.copy(fixed, out / "fixed.json")
for name in NAMES:
    lora = models / f"trocr-glm{name}-h0/lora"
    (out / name).mkdir(exist_ok=True)
    with safe_open(lora / "adapter_model.safetensors", "pt") as f:
        save_file({k: f.get_tensor(k).to(torch.float16) for k in f.keys()}, out / name / "adapter_model.safetensors", {"format": "pt"})
    config = json.loads((lora / "adapter_config.json").read_text())
    (out / name / "adapter_config.json").write_text(json.dumps({k: config[k] for k in ("r", "lora_alpha")}))
print(f"{sum(p.stat().st_size for p in out.rglob('*') if p.is_file()) / 1e9:.2f} GB in {out}")
