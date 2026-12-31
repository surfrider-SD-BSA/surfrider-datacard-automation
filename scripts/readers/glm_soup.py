"""One reader that is the exact average of several tuned GLM readers: same size of base, no new training.
Each tuned reader is the base plus a change B@A per layer. Stacking the A's and the B's (B divided by the number of readers)
gives the average of the changes exactly. Averaging the A's and the B's on their own would not.

    python glm_soup.py --half 0 --tag glmsoup glmfull glmhard

Only average readers trained on the same half (none may have seen the test boxes) and the same picture (ROW, ROWSIZE).
"""

import argparse
import json
import pathlib

import torch
from safetensors.torch import load_file, save_file

ROOT = pathlib.Path(__file__).resolve().parents[2]
a = argparse.ArgumentParser()
a.add_argument("--half", type=int, required=True)
a.add_argument("--tag", required=True)
a.add_argument("tags", nargs="+")
a = a.parse_args()
assert a.tag not in a.tags, "the average needs a name of its own"
src = [ROOT / "out" / "models" / f"trocr-{t}-h{a.half}" / "lora" for t in a.tags]
for t, s in zip(a.tags, src):
    assert (s.parent / "held-out.json").exists(), f"{t}: training not finished"
cfg = [json.loads((s / "adapter_config.json").read_text()) for s in src]
for c in cfg:
    assert (c["r"], c["lora_alpha"], sorted(c["target_modules"])) == (
        cfg[0]["r"],
        cfg[0]["lora_alpha"],
        sorted(cfg[0]["target_modules"]),
    ), "different shapes"
    assert not (
        c.get("use_dora")
        or c.get("use_rslora")
        or c.get("rank_pattern")
        or c.get("alpha_pattern")
        or c.get("modules_to_save")
    ), "not a plain LoRA"
w = [load_file(str(s / "adapter_model.safetensors")) for s in src]
n = len(w)
for x in w:
    assert x.keys() == w[0].keys(), "different layers"
new, worst, apart = {}, 0.0, []
for k in w[0]:
    if ".lora_A." not in k:
        continue
    kb = k.replace(".lora_A.", ".lora_B.")
    A = [x[k].float() for x in w]
    B = [x[kb].float() for x in w]
    assert A[0].dim() == 2 and B[0].dim() == 2, k
    new[k] = torch.cat(A, 0).contiguous()
    new[kb] = (torch.cat(B, 1) / n).contiguous()
    each = [b @ q for b, q in zip(B, A)]
    mean = sum(each) / n
    size = mean.norm().item() + 1e-12
    worst = max(worst, (new[kb] @ new[k] - mean).norm().item() / size)
    if n > 1:
        apart.append(
            torch.nn.functional.cosine_similarity(each[0].flatten(), each[1].flatten(), 0).item()
        )
assert new.keys() == w[0].keys(), "some weights were left out"
assert worst < 1e-4, worst
out = ROOT / "out" / "models" / f"trocr-{a.tag}-h{a.half}" / "lora"
out.mkdir(parents=True, exist_ok=True)
save_file(new, str(out / "adapter_model.safetensors"), metadata={"format": "pt"})
c = dict(cfg[0])
c["r"] = cfg[0]["r"] * n
c["lora_alpha"] = cfg[0]["lora_alpha"] * n  # alpha / r, the strength, stays the same
(out / "adapter_config.json").write_text(json.dumps(c, indent=2))
print(
    f"averaged {n} readers {a.tags} half {a.half}: {len(new) // 2} layers, largest rounding error {worst:.1e}, "
    f"first two alike (cosine) {sum(apart) / max(1, len(apart)):.2f}, wrote {out}",
    flush=True,
)
