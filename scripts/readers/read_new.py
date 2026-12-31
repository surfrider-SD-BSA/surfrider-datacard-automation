"""One trained reader reads the new test cleanups (out/newtest, newtest-pics.py): SRC=glmrow ROW=1 read_new.py -> out/models/trocr-new-SRC-h0/held-out.json"""

import json
import os
import pathlib
import sys

from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).parent))
R = pathlib.Path(__file__).resolve().parents[2] / "out" / os.environ.get("DIR", "newtest")
h = os.environ.get("H", "0")
os.environ.update(
    EVAL_ONLY="1",
    READ_INDEX=f"out/{R.name}/read.json",
    TAG={"newtest": "new-"}.get(R.name, R.name + "-") + os.environ["SRC"],
)
import train_vlm as T

for d, f in ((T._join, "join-index"), (T._full, "full-index")):
    d.update(json.loads((R / f"{f}.json").read_text()))
T.joined = lambda e: Image.open(R / "join" / "png" / e["file"]).convert("L")
T.whole = lambda e: Image.open(R / "full" / "png" / e["file"]).convert("L")
if os.environ["ROW"] in (
    "2",
    "3",
):  # there "strip" means another row's tallies; these are their own
    p = T.picture
    T.picture = lambda e, a: p({k: v for k, v in e.items() if k != "strip"}, a)
if os.environ.get("SHOW"):
    I = json.loads((R / "read.json").read_text())[:: int(os.environ["SHOW"])]
    s = [T.picture(e, False) for e in I]
    im = Image.new("RGB", (s[0].width * 3, s[0].height * 3))
    [im.paste(q, (i % 3 * q.width, i // 3 * q.height)) for i, q in enumerate(s[:9])]
    im.save(os.environ["OUTPNG"])
    sys.exit()
sys.argv = ["train_vlm.py", "--half", h]
T.main()
