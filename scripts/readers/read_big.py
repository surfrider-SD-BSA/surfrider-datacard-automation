"""One trained reader reads the 38,181 boxes of cards without a spreadsheet (big-merge.py), 6,000 at a time; a part already read is skipped,
so it can be stopped and started. SRC=glmsoup4 ROW=3 H=0 read_big.py -> out/models/trocr-big-SRC-N-h0/held-out.json"""

import json
import os
import pathlib
import sys

from PIL import Image

sys.path.insert(0, str(pathlib.Path(__file__).parent))
ROOT = pathlib.Path(__file__).resolve().parents[2]
R = ROOT / "out/big"
L = json.loads((R / "read.json").read_text())
name = os.environ.get("LIST")  # LIST=typed: only the boxes of out/big/list-typed.json
if name:
    W = set(json.loads((R / f"list-{name}.json").read_text()))
    n = name
    L = [e for e in L if e["key"] in W]
else:
    n = int(os.environ["PART"])
    size = 6000
    L = L[n * size : (n + 1) * size]
src, h = os.environ["SRC"], os.environ.get("H", "0")
tag = f"big-{src}-{n}"
done = ROOT / f"out/models/trocr-{tag}-h{h}/held-out.json"
if not L or (done.exists() and len(json.loads(done.read_text())) == len(L)):
    print("nothing to do for part", n)
    sys.exit(0)
small = any(src.endswith(x) for x in ("glmmore", "glmcount", "glmmarks", "glmcountclean"))
if small:  # into the file the reader opens, not only here: until 30 Dec 21:20 it never got there and the tally half stayed blank
    for e in L:
        e["strip"] = "../../big/strip/png/" + e["file"]
(R / f"read-{n}.json").write_text(json.dumps(L))
os.environ.update(EVAL_ONLY="1", READ_INDEX=f"out/big/read-{n}.json", TAG=tag)
import train_vlm as T

T._full.update(json.loads((R / "full-index.json").read_text()))
T.whole = lambda e: Image.open(R / "full/png" / e["file"]).convert("L")
# 30 Dec: ROW must be the picture the reader was trained on (24 Dec more, count and marks were shown ROW=3, and without the tally column cut out ROW=1 is half blank: big-strips.py)
assert small == (os.environ.get("ROW") == "1"), (
    f"wrong picture for {src}: ROW={os.environ.get('ROW')}"
)
if small:
    miss = [e["key"] for e in L if not (R / "strip/png" / e["file"]).exists()]
    print(len(miss), "boxes without a tally column of", len(L))
    assert len(miss) < len(L) * 0.1, "cut the tally columns first (big-strips.py)"
if os.environ.get("SHOW"):
    s = [T.picture(e, False) for e in L[: int(os.environ["SHOW"])]]
    im = Image.new("RGB", (s[0].width * 3, (s[0].height + 6) * -(-len(s) // 3)), "red")
    [im.paste(q, (i % 3 * q.width, i // 3 * (q.height + 6))) for i, q in enumerate(s)]
    im.save(R / "show.png")
    sys.exit(0)
sys.argv = ["train_vlm.py", "--half", h]
T.main()
