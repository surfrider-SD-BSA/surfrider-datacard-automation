"""Train a new small reading model (GLM-OCR, PaddleOCR-VL, OvisOCR, LightOnOCR: chat-style picture-to-text models) on
our cards with LoRA (small added weights; the model's own weights stay as they are), then read the held-out half.
Same halves and output as train_crnn.py, so make_tuned.py, combine_own.py and the scorers take it as they are.

  python train_vlm.py --half H [--epochs 3]     (venv-vlm Python)  -> out/models/trocr-TAG-hH/held-out.json
Env: MODEL (hub name), TAG, SEED, LR (1e-4), RANK (32), BATCH (8), CHECKPOINT (1 = save memory), OURS_REPEAT (1), LIMIT, NO_SAVE=1,
     PUBSETS (public number sets mixed in, comma list, e.g. nist,rain8kn), PER_EPOCH (public boxes an epoch, 3000),
     BIG_REPEAT (extra copies of our 100+ boxes, 0), FREEZE_VISION=1 (LoRA on the text half only),
     EVAL_ONLY=1 + SRC (read with out/models/trocr-SRC-hH/lora, no training), READ_INDEX (json under the repo: read those boxes instead),
     DIGITS (1: only digits and the end can be written), BEAMS (1), VIEWS (1: read each box this many ways and vote),
     ACCUM (1: add up this many batches before each weight update, so BATCH=1 ACCUM=2 learns like BATCH=2 in less memory).
Big reader: MODEL=Qwen/Qwen3.5-4B (4.7B, 5x GLM-OCR) with CHECKPOINT=1 BATCH=1 ACCUM=2; Qwen3.5 answers without its
"thinking" part. A copy of the added weights is saved after every round (lora/), so a stopped run keeps its last round."""

import argparse
import json
import os
import pathlib
import random
import re
import sys
import time
import zlib

os.environ.setdefault(
    "MIOPEN_FIND_MODE", "FAST"
)  # the AMD GPU's kernel search: quick, not exhaustive
sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

import numpy as np
import torch
from PIL import Image, ImageDraw

ROOT = pathlib.Path(__file__).resolve().parents[2]
DATA = ROOT / "out" / "exp" / "fake"  # which boxes are which kind of lesson (not in git)
BOXES = ROOT / "out" / "boxes-wide-shift2"
DT = {"bf16": torch.bfloat16, "fp16": torch.float16, "fp32": torch.float32}[
    os.environ.get("DTYPE", "bf16")
]  # DTYPE: older GPUs (Kaggle T4/P100) lack fast bf16
WIDE_PNG = ROOT / "out" / "exp" / "fake" / "wide" / "png"
TALL_ROWS = {"69", "82", "94", "100", "105", "110"}
NUM = re.compile(r"\d{0,4}")
ASK = "Read the handwritten number in this image. Reply with the digits only."
PROMPTS = {
    "GLM-OCR": "Text Recognition:",
    "PaddleOCR-VL": "OCR:",
    "OvisOCR": ASK,
    "LightOnOCR": None,
}

T0 = time.time()
_shown = [-1.0]


def progress(done, total, what):
    """One line the Discord bot reads for "% done" and time left: whole job, training and reading together."""
    p = 100 * done / max(1, total)
    if p - _shown[0] >= 1 or done >= total:
        _shown[0] = p
        print(f"progress {p:.1f}% ({what}), {time.time() - T0:.0f} s", flush=True)


def _end_now(kind, error, where):
    """An error ends the program at once: with the AMD card python can hang while closing, and then the job list waits for hours (27 Dec)."""
    import traceback

    traceback.print_exception(kind, error, where)
    sys.stdout.flush()
    sys.stderr.flush()
    os._exit(1)


sys.excepthook = _end_now


def path(e):
    # TALL=1: the six rows whose boxes are cut too short (half a number shows) use the full-height picture instead.
    if os.environ.get("TALL") and "dir" not in e and e["key"].split(":")[2] in TALL_ROWS:
        full = ROOT / "out" / "boxes-tall" / "png" / e["file"]
        if full.exists():
            return full
    return (ROOT / "out" / e["dir"] / "png" if "dir" in e else WIDE_PNG) / e["file"]


def load(file, augment):
    img = file if isinstance(file, Image.Image) else Image.open(file).convert("L")
    if augment:
        w, h = img.size
        t, b = random.randint(0, h // 10), random.randint(0, h // 10)
        l, r = random.randint(0, w // 12), random.randint(0, w // 12)
        img = img.crop((l, t, w - r, h - b))
        a = np.asarray(img, np.float32) / 255
        a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
        img = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
        img = img.rotate(random.uniform(-4, 4), Image.BILINEAR, fillcolor=int(np.median(a) * 255))
    return img


def fit(img, PW, PH):
    """The picture as large as fits, centred on its own paper colour."""
    w, h = img.size
    s = min(PH / h, PW / w)
    img = img.resize((max(1, round(w * s)), max(1, round(h * s))), Image.BICUBIC)
    canvas = Image.new("L", (PW, PH), int(np.median(np.asarray(img))))
    canvas.paste(img, ((PW - img.size[0]) // 2, (PH - img.size[1]) // 2))
    return canvas


def spill(strip, box, written=None):
    """A counting lesson whose tallies run on from the tally column into the box: the strip's last groups moved into the empty box."""
    a = np.asarray(strip)
    h, w = a.shape
    paper = int(np.median(a))
    body = a[int(h * 0.2) : int(h * 0.82), : int(w * 0.93)] < paper - 40
    ink = body.any(0) & (body.mean(0) < 0.9)
    on = np.flatnonzero(ink)
    if len(on) < 20:
        return strip, box
    room = int(box.size[0] * 0.66)
    last = on[-1] + 1
    starts = [int(x) for x, gap in zip(on[1:], np.diff(on)) if gap >= 5 and last - x <= room]
    joined = lambda x: max(
        (len(r) for r in "".join("#" if v else " " for v in ink[x:last]).split()), default=0
    )
    starts = [
        x for x in starts if joined(x) >= 14
    ]  # at least one crossed group: one or two loose strokes would look like a 1 or an 11
    if not starts:
        return strip, box
    x = max(0, random.choice(starts) - 2)
    piece = strip.crop((x, int(h * 0.12), min(w, last + 2), int(h * 0.9)))
    box = box.copy()
    bw, bh = box.size
    k = min(1.0, bh * 0.9 / piece.size[1])
    piece = piece.resize((max(1, int(piece.size[0] * k)), max(1, int(piece.size[1] * k))))
    src = written or box
    sw, sh = src.size
    number = src.crop(
        (int(sw * 0.3), int(sh * 0.08), int(sw * 0.95), int(sh * 0.92))
    )  # the box's written number
    box.paste(piece, (int(bw * 0.27), (bh - piece.size[1]) // 2))
    strip = strip.copy()
    strip.paste(paper, (x, 0, min(w, last + 2), h))
    if os.environ.get("NUMSTRIP") == "1" and random.random() < 0.5:
        # A volunteer who wrote the total at the end of the tally column: the number goes where the moved tallies were.
        room_w, room_h = min(w, last + 2) - x, int(h * 0.7)
        k = min(room_h / number.size[1], room_w / number.size[0], 1.2)
        if k > 0.35:
            n = number.resize((max(1, int(number.size[0] * k)), max(1, int(number.size[1] * k))))
            strip.paste(n, (x + (room_w - n.size[0]) // 2, (h - n.size[1]) // 2))
    return strip, box


def ink_of(e):
    """The written number of a clean box: its ink as darkness (0 = paper), cropped close, and the box picture with it wiped out."""
    a = np.asarray(Image.open(path(e)).convert("L"), np.float32)
    h, w = a.shape
    paper = float(np.median(a))
    y0, y1, x0, x1 = int(h * 0.15), int(h * 0.85), int(w * 0.275), int(w * 0.91)
    body = a[y0:y1, x0:x1]
    on = body < paper - 30
    # Only a number that sits whole inside the box: ink at the edge means a piece would be left behind; a lot of ink means tallies.
    if on[:, :2].any() or on[:, -2:].any() or on[:2].any() or on[-2:].any() or on.mean() > 0.16:
        return None
    ys, xs = np.flatnonzero(on.sum(1) > 0), np.flatnonzero(on.sum(0) > 0)
    if len(xs) < 2 or len(ys) < 8:
        return None
    dark = np.clip(paper - body, 0, 255)
    dark[dark < 12] = 0
    blank = a.copy()
    blank[y0:y1, x0:x1] = np.where(dark > 0, paper, body)
    return dark[ys[0] : ys[-1] + 1, xs[0] : xs[-1] + 1], blank, paper, (x0, x1, y0, y1)


def is_digits(e):
    """The box holds written digits, not tally marks: few strokes across any line, and a one-digit number is one piece."""
    got = ink_of(e)
    if not got:
        return False
    on = got[0] > 30
    n = len(str(e["sheet"]).strip())
    runs = (np.diff(np.pad(on, ((0, 0), (1, 1))).astype(int), axis=1) == 1).sum(1)
    gaps = (np.diff(np.pad(on.any(0), 1).astype(int)) == 1).sum()
    return (
        np.percentile(runs, 90) <= 2 * n
        and (n > 1 or gaps == 1)
        and on.shape[1] > 0.3 * on.shape[0]
    )


def marked(e):
    """MARKS=1 lessons from our own writing. struck: another number crossed out, then this one. gone: this one crossed out (0).
    mark: ~ x < or a plus-like mark before this one. beside: tally marks in the box, then this number (the number is the answer). one: a real written 1 before a two-digit number (a hundred)."""
    kind = e["marks"]
    got = ink_of(e)
    other = ink_of(e["other"]) if e.get("other") else None
    if not got or (e.get("other") and not other):
        return None
    dark, blank, paper, (x0, x1, y0, y1) = got
    W, H = x1 - x0, y1 - y0
    size = lambda d, k: np.asarray(
        Image.fromarray(d).resize(
            (max(2, int(d.shape[1] * k)), max(6, int(d.shape[0] * k))), Image.BILINEAR
        )
    )

    def pen(shape, lines, width):
        im = Image.new("L", (shape[1] * 4, shape[0] * 4), 0)
        d = ImageDraw.Draw(im)
        for l in lines:
            d.line(
                [(x * 4, y * 4) for x, y in l],
                fill=255,
                width=max(2, int(width * 4)),
                joint="curve",
            )
        return np.asarray(im.resize((shape[1], shape[0]), Image.LANCZOS), np.float32) / 255 * strong

    strong = float(np.percentile(dark[dark > 0], 80))
    r = random.random

    def scribble(d):
        h, w = d.shape
        pad = 3
        out = np.pad(d, pad)
        n = random.choice((1, 2, 3, 5))
        lines = []
        if n == 5:
            m = random.randint(5, 9)
            lines = [
                [
                    (pad + w * i / m + r() * 2, pad + (h * 0.95 if i % 2 else h * 0.05) + r() * 3)
                    for i in range(m + 1)
                ]
            ]
        else:
            for i in range(n):
                y = h * (0.25 + 0.5 * (i + r()) / n)
                t = h * (r() - 0.5) * 0.7
                lines.append([(1, pad + y + t), (w + pad * 2 - 2, pad + y - t)])
        return np.maximum(out, pen(out.shape, lines, 1.3 + r()))

    if kind == "beside":
        strokes = [ink_of(q) for q in e["strokes"]]
        if any(q is None or q[0].shape[0] < 0.6 * dark.shape[0] for q in strokes):
            return None
        tail, strokes = (
            (strokes[4:], strokes[:4]) if e.get("sum") else ([], strokes)
        )  # sum: the tallies add up to the written number (5 = four strokes and a slash)
        h = dark.shape[0]
        strokes = [size(q[0], h / q[0].shape[0] * (0.85 + 0.3 * r())) for q in strokes]
        H2 = max(q.shape[0] for q in strokes)
        row = []
        for q in strokes:
            top = random.randint(0, H2 - q.shape[0])
            row += [
                np.pad(q, ((top, H2 - q.shape[0] - top), (0, 0))),
                np.zeros((H2, random.randint(2, 5)), q.dtype),
            ]
        group = np.concatenate(row[:-1], 1)
        if len(strokes) == 4 and e.get("sum") != 4:
            y = H2 * (0.6 + 0.3 * r())
            group = np.pad(group, ((0, 0), (3, 3)))
            group = np.maximum(
                group,
                pen(
                    group.shape,
                    [[(1, y), (group.shape[1] - 2, H2 * (0.1 + 0.35 * r()))]],
                    1.3 + r(),
                ),
            )
        for q in tail:
            q = size(q[0], h / q[0].shape[0] * (0.85 + 0.3 * r()))
            g = max(group.shape[0], q.shape[0])
            pad2 = lambda d: np.pad(d, ((g - d.shape[0], 0), (0, 0)))
            group = np.concatenate(
                [pad2(group), np.zeros((g, random.randint(3, 7)), group.dtype), pad2(q)], 1
            )
        parts = [group, dark]
        if e.get(
            "stack"
        ):  # STACK: the tallies across the top of the box and the number under them (the number is the answer)
            g = size(group, h * (0.6 + 0.4 * r()) / group.shape[0])
            w = max(g.shape[1], dark.shape[1])
            sp = int(h * (0.05 + 0.2 * r()))
            lay = lambda d: np.pad(
                d, ((0, 0), (o := random.randint(0, w - d.shape[1]), w - d.shape[1] - o))
            )
            parts = [np.concatenate([lay(g), np.zeros((sp, w), g.dtype), lay(dark)], 0)]
    elif kind == "plus":  # PLUS: "7+2" written in the box: the answer is the sum
        h = dark.shape[0]
        b = int(h * (0.4 + 0.2 * r())) + 2
        y = b / 2
        mk = pen(
            (b, b),
            [
                [(1, y + r() * 2), (b - 1, y - r() * 2)],
                [(b / 2 + r() * 2, 1), (b / 2 - r() * 2, b - 1)],
            ],
            1.2 + r(),
        )
        top = (h - b) // 2
        parts = [
            dark,
            np.pad(mk, ((max(0, top), max(0, h - b - top)), (0, 0))),
            size(other[0], h / other[0].shape[0] * (0.85 + 0.3 * r())),
        ]
    elif kind == "tick":  # a short stray stroke before the number, high or low: not a 1
        h = dark.shape[0]
        b = max(5, int(h * (0.3 + 0.25 * r())))
        q = size(other[0], b / other[0].shape[0]) * (0.5 + 0.5 * r())
        top = int((h - q.shape[0]) * random.choice((0, 0, 0.15, 1))) if h > q.shape[0] else 0
        parts = [np.pad(q, ((top, max(0, h - top - q.shape[0])), (0, 0))), dark]
    elif kind == "gone":
        parts = [scribble(dark)]
    elif kind == "struck":
        parts = [scribble(size(other[0], min(1.3, dark.shape[0] / other[0].shape[0]))), dark]
    elif kind == "one":
        parts = [size(other[0], dark.shape[0] / other[0].shape[0] * (0.9 + 0.2 * r())), dark]
    else:
        h = dark.shape[0]
        m = random.choice("~~x<")
        b = int(h * 0.55) + 2
        y = b * 0.5
        lines = {
            "~": [[(1, y + 2), (b * 0.25, y - 2), (b * 0.5, y), (b * 0.75, y + 2), (b - 1, y - 2)]],
            "x": [[(1, 1), (b - 1, b - 1)], [(b - 1, 1), (1, b - 1)]],
            "<": [[(b - 2, 1), (1, y), (b - 2, b - 1)]],
        }[m]
        mk = pen((b, b), lines, 1.2 + r())
        top = (h - b) // 2
        parts = [np.pad(mk, ((max(0, top), max(0, h - b - top)), (0, 0))), dark]
    gap = int(dark.shape[0] * (0.3 + 0.4 * r())) if kind == "beside" else int(3 + 4 * r())
    tw = sum(q.shape[1] for q in parts) + gap * (len(parts) - 1)
    th = max(q.shape[0] for q in parts)
    k = min(1.0, W * 0.97 / tw, H * 0.97 / th)
    if k < 0.45:
        return None
    parts = [size(q, k) for q in parts]
    gap = int(gap * k)
    tw = sum(q.shape[1] for q in parts) + gap * (len(parts) - 1)
    x = x0 + int((W - tw) * r()) if W > tw else x0
    for q in parts:
        y = y0 + max(0, (H - q.shape[0]) // 2)
        q = q[: y1 - y0, : max(0, x1 - x)]
        blank[y : y + q.shape[0], x : x + q.shape[1]] = np.minimum(
            blank[y : y + q.shape[0], x : x + q.shape[1]], paper - q
        )
        x += q.shape[1] + gap
    return Image.fromarray(np.clip(blank, 0, 255).astype(np.uint8))


_join = {}


def JOIN():
    if not _join:
        _join.update(json.loads((ROOT / "out" / "boxes-join" / "index.json").read_text()))
    return _join


def joined(e):
    return Image.open(ROOT / "out" / "boxes-join" / "png" / e["file"]).convert("L")


_full = {}


def FULL():
    if not _full:
        _full.update(json.loads((ROOT / "out" / "boxes-full" / "index.json").read_text()))
        if os.environ.get("HARD"):
            _full.update(
                {
                    k: v[:5]
                    for k, v in json.loads(
                        (ROOT / "out" / "hard" / "full-index.json").read_text()
                    ).items()
                }
            )  # files there start with u- (the light ones carry two numbers more)
    return _full


def whole(e):
    return Image.open(
        (
            ROOT / "out" / "hard" / "full"
            if e["file"].startswith("u-")
            else ROOT / "out" / "boxes-full"
        )
        / "png"
        / e["file"]
    ).convert("L")


def crowd_picture(e, augment):
    """A crowded-tally lesson (tally_steps.crowd) laid out exactly as full_picture does: the box on top, the whole row below."""
    m = steps_mod()
    line = m.drawn(e)
    _, left, right, top, bh, _ = m.parts(e)
    at, end = (m.MORE()[e["file"]] if e["key"].startswith("u-") else FULL()[e["file"]])[0:4:3]
    shown = line.crop((at, top, min(end, line.size[0]), top + bh))
    if augment:
        a = np.asarray(line, np.float32) / 255
        a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
        line = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
    PW, PH = map(int, os.environ.get("ROWSIZE", "728x280").split("x"))
    top_h = 144 if PH == 280 else 156
    page = Image.new("L", (PW, PH), 255)
    page.paste(fit(line, PW, PH - top_h - 4), (0, top_h + 4))
    page.paste(fit(load(shown, augment), PW, top_h), (0, 0))
    return page.convert("RGB")


def full_picture(e, augment):
    """ROW=3: 728 x 280. Top: the box. Below: the whole row in one piece, from the printed label (people start their tallies on it) to past the box's
    right line, with a third of a row above and below (boxes-full, full-crops.py). Lessons are drawn into both, as in ROW=2."""
    if e.get("steps"):
        return crowd_picture(e, augment)
    raw = Image.open(path(e)).convert("L")
    changed = marked(e) if e.get("marks") else None
    box = changed or raw
    shown = box
    row = whole(e)
    at, left, right, _, top = FULL()[e["file"]]
    H = row.size[1]
    bh = min(raw.size[1], H - top)
    paper = lambda im: int(np.median(np.asarray(im)))
    column = row.crop((0, 0, left, H))
    rest = row.crop((left, 0, row.size[0], H))
    if (
        e.get("strip") and e["strip"] != e["file"]
    ):  # a lesson beside another row's tallies (and label)
        o = whole({"file": e["strip"]})
        ol = FULL()[e["strip"]][1]
        column = o.crop((0, 0, ol, o.size[1])).resize((max(1, round(ol * H / o.size[1])), H))
    if e.get(
        "hide"
    ):  # a counting lesson: the box, what sticks out of it above, below and past the printed line are wiped
        shown = Image.new("L", box.size, paper(box))
        c = np.asarray(column).copy()
        pc = int(np.median(c))
        lo = max(0, c.shape[1] - 36)
        dark = (c[top : top + bh, lo:] < pc - 12).mean(0)
        cut = lo + int(dark.argmax()) + 3 if dark.max() > 0.5 else c.shape[1] - 6
        c[:, cut:] = pc
        column = Image.fromarray(c)
        rest.paste(paper(box), (0, 0, right - left, H))
        if os.environ.get("SPILL") == "1" and random.random() < 0.5:
            # only the tally column, not the label, may be moved into the box
            lab = min(FULL_LABEL(e), column.size[0] - 40)
            band, shown = spill(column.crop((lab, top, column.size[0], top + bh)), shown, box)
            column.paste(band, (lab, top))
    rest.paste(shown.crop((left - at, 0, min(shown.size[0], right - at), bh)), (0, top))
    line = Image.new("L", (column.size[0] + rest.size[0], H), paper(row))
    line.paste(column, (0, 0))
    line.paste(rest, (column.size[0], 0))
    if augment:  # light: cropping or turning a long row would drop marks
        a = np.asarray(line, np.float32) / 255
        a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
        line = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
    PW, PH = map(int, os.environ.get("ROWSIZE", "728x280").split("x"))
    top_h = (
        144 if PH == 280 else 156
    )  # ROWSIZE=1120x392: the row about as large as it was scanned and more
    page = Image.new("L", (PW, PH), 255)
    page.paste(fit(line, PW, PH - top_h - 4), (0, top_h + 4))
    if os.environ.get("CARD") == "1":
        page.paste(fit(load(shown, augment), 288, 144), (0, 0))
        page.paste(0, (296, 0, 300, 144))
        page.paste(
            same_card(e, augment, 420, 144), (308, 0)
        )  # a black bar between this box and the others
    else:
        page.paste(fit(load(shown, augment), PW, top_h), (0, 0))
    return page.convert("RGB")


_cards = {}


def same_card(e, augment, W, H):
    """CARD=1: ten other boxes of the same card beside the box, so the reader sees how this person writes a 1, a 7 or two strokes. In row order; picked anew each time while training."""
    if not _cards:
        for q in json.loads((BOXES / "index.json").read_text()):
            _cards.setdefault(q["key"].rsplit(":", 1)[0], []).append(q)
    mine = [q for q in _cards.get(e["key"].rsplit(":", 1)[0], []) if q["key"] != e["key"]]
    page = Image.new("L", (W, H), 255)
    if len(mine) > 10:
        mine = (
            sorted(random.sample(mine, 10), key=lambda q: mine.index(q))
            if augment
            else [mine[round(i * (len(mine) - 1) / 9)] for i in range(10)]
        )
    if augment and random.random() < 0.15:
        mine = []  # a card may have only this box
    cw, ch = W // 5, H // 2
    for i, q in enumerate(mine):
        im = Image.open(path({k: q[k] for k in ("key", "file")})).convert("L")
        page.paste(
            fit(im.crop((int(im.size[0] * 0.2), 0, im.size[0], im.size[1])), cw - 4, ch - 4),
            (i % 5 * cw + 2, i // 5 * ch + 2),
        )
    return page


def FULL_LABEL(e):
    return max(
        0, FULL()[e["file"]][1] - JOIN()[e["file"]][1]
    )  # where the tally column starts in the whole row


def steps_mod():
    sys.path.insert(0, str(pathlib.Path(__file__).parent)) if str(
        pathlib.Path(__file__).parent
    ) not in sys.path else None
    import tally_steps

    return tally_steps


def picture(e, augment):
    # Every picture the same size (160 x 384): the PC's AMD GPU re-tunes for
    # each new picture size, so mixed sizes made a training step take minutes.
    # PIC=2 doubles the size (768 x 320) so dense tally marks stay visible.
    # ROW=1: the whole row, 448 x 280: the box on top, that row's tally column below (boxes-strip, strip-crops.mjs).
    # ROW=2: 616 x 280. Top: the box, as in ROW=1. Below: the tally column, the box and a bit past its right line as ONE unbroken picture at one scale
    # (boxes-join, join-crops.mjs), so tallies that run on into the box are neither cut nor shown twice. Lessons are drawn into both.
    if os.environ.get("ROW") == "4":
        return steps_mod().picture(e, augment)  # count the tallies out loud (tally_steps.py)
    if os.environ.get("ROW") == "3":
        return full_picture(e, augment)
    if os.environ.get("ROW") == "2":
        raw = Image.open(path(e)).convert("L")
        changed = marked(e) if e.get("marks") else None
        row = joined(e)
        at, left, right, _ = JOIN()[e["file"]]
        blank = lambda im: Image.new("L", im.size, int(np.median(np.asarray(im))))
        box = changed or raw
        shown = box
        column = row.crop((0, 0, left, row.size[1]))
        if e.get("strip") and e["strip"] != e["file"]:  # a lesson beside another row's tally column
            o = joined({"file": e["strip"]})
            ol = JOIN()[e["strip"]][1]
            column = o.crop((0, 0, ol, o.size[1])).resize(
                (max(1, round(ol * row.size[1] / o.size[1])), row.size[1])
            )
        tail = row.crop((right, 0, row.size[0], row.size[1])) if right < row.size[0] else None
        if e.get("hide"):
            shown = blank(box)
            c = np.asarray(column).copy()
            paper = int(np.median(c))
            lo = max(0, c.shape[1] - 36)
            dark = (c[:, lo:] < paper - 12).mean(0)
            cut = lo + int(dark.argmax()) + 3 if dark.max() > 0.5 else c.shape[1] - 6
            c[:, cut:] = paper
            column = Image.fromarray(c)  # nothing of the hidden number past the printed line
            if os.environ.get("SPILL") == "1" and random.random() < 0.5:
                column, shown = spill(column, shown, box)
        inner = shown.crop((left - at, 0, min(shown.size[0], right - at), shown.size[1]))
        line = Image.new(
            "L",
            (column.size[0] + inner.size[0] + (tail.size[0] if tail else 0), row.size[1]),
            int(np.median(np.asarray(row))),
        )
        line.paste(column, (0, 0))
        line.paste(inner, (column.size[0], 0))
        tail and line.paste(tail, (column.size[0] + inner.size[0], 0))
        if augment:  # light: cropping or turning a long row would drop marks
            a = np.asarray(line, np.float32) / 255
            a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
            line = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
        page = Image.new("L", (616, 280), 255)
        page.paste(fit(load(shown, augment), 616, 144), (0, 0))
        page.paste(fit(line, 616, 132), (0, 148))
        return page.convert("RGB")
    if os.environ.get("ROW") == "1":
        box = written = load((marked(e) if e.get("marks") else None) or path(e), augment)
        if e.get("hide"):
            box = Image.new(
                "L", box.size, int(np.median(np.asarray(box)))
            )  # a counting lesson: only the tallies show
        strip = ROOT / "out" / "boxes-strip" / "png" / e.get("strip", e["file"])
        im = Image.open(strip).convert("L") if strip.exists() else None
        if e.get("hide") and im and os.environ.get("SPILL") == "1" and random.random() < 0.5:
            im, box = spill(im, box, written)
        page = Image.new("L", (448, 280), 255)
        page.paste(fit(box, 448, 144), (0, 0))
        if im:
            if augment:  # lighter than the box's: cropping or turning a long strip would drop marks
                a = np.asarray(im, np.float32) / 255
                a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
                im = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8))
            page.paste(fit(im, 448, 132), (0, 148))
        return page.convert("RGB")
    k = int(os.environ.get("PIC", "1"))
    return fit(load(path(e), augment), 384 * k, 160 * k).convert("RGB")


def clean(t):
    d = "".join(ch for ch in t if ch.isdigit())[:4]
    return d.lstrip("0") or ("0" if "0" in d else "")


def main():
    from peft import LoraConfig, get_peft_model
    from transformers import (
        AutoModelForImageTextToText,
        AutoProcessor,
        LightOnOcrForConditionalGeneration,
    )

    ap = argparse.ArgumentParser()
    ap.add_argument("--half", type=int, required=True)
    ap.add_argument("--epochs", type=int, default=3)
    args = ap.parse_args()
    seed = int(os.environ.get("SEED", "0"))
    random.seed(seed)
    torch.manual_seed(seed)
    name = os.environ["MODEL"]
    tag = os.environ.get("TAG", "vlm1")
    out = ROOT / "out" / "models" / f"trocr-{tag}-h{args.half}"
    out.mkdir(parents=True, exist_ok=True)
    dev = (
        "cpu"
        if os.environ.get("CPU")
        else "cuda"
        if torch.cuda.is_available()
        else "mps"
        if torch.backends.mps.is_available()
        else "cpu"
    )
    limit = int(os.environ.get("LIMIT", "0")) or None

    index = json.loads((BOXES / "index.json").read_text())
    scans = sorted({e["key"].split(":")[0] for e in index} - {"oceanside-9.06"})
    part = {s: i % 2 for i, s in enumerate(scans)}
    if os.environ.get(
        "FOLDS"
    ):  # FOLDS=4: test on cleanups holding about a quarter of the boxes (--half 0-3), learn from all the rest
        load_of = [0] * int(os.environ["FOLDS"])
        size = {s: sum(e["key"].split(":")[0] == s for e in index) for s in scans}
        for s in sorted(scans, key=lambda s: (-size[s], s)):
            part[s] = load_of.index(min(load_of))
            load_of[part[s]] += size[s]
        print("boxes in each part:", load_of, flush=True)
    side = lambda e: part.get(e["key"].split(":")[0], 99)  # oceanside-9.06 is never a test
    ok = lambda e: NUM.fullmatch(str(e["sheet"]).strip()) is not None
    ours = [e for e in index if side(e) != args.half and ok(e)]
    test = [e for e in index if side(e) == args.half]
    public = []
    for p in filter(None, os.environ.get("PUBSETS", "").split(",")):
        public += [
            e
            for e in json.loads((ROOT / "out" / "public" / p / "index.json").read_text())
            if ok(e) and str(e["sheet"]).strip()
        ]
    if os.environ.get(
        "READ_INDEX"
    ):  # read another set of boxes instead of the held-out half (e.g. untyped cards, for self-training)
        test = [
            dict(e, sheet=e.get("sheet", ""))
            for e in json.loads((ROOT / os.environ["READ_INDEX"]).read_text())
        ]
    if (
        os.environ.get("HIDETEST") == "1"
    ):  # reading only: every box's own number is covered (as in HIDE lessons), so the answer is the count of the tallies beside it
        assert os.environ.get("EVAL_ONLY") == "1" and not os.environ.get("SPILL"), (
            "HIDETEST is for reading, without SPILL"
        )
        test = [dict(e, hide=True) for e in test]
    smoke = int(os.environ.get("SMOKE", "0"))
    test = (
        test[:3] if smoke else test
    )  # SMOKE=N: the whole job in miniature, N boxes a round and 3 read
    if limit:
        ours, test, public = ours[:limit], test[:limit], public[:limit]
    big = [
        e for e in ours if str(e["sheet"]).strip().isdigit() and int(str(e["sheet"]).strip()) >= 100
    ]
    big_rep = int(os.environ.get("BIG_REPEAT", "0"))
    per_epoch = int(os.environ.get("PER_EPOCH", "3000"))
    # HIDE=1 (with ROW=1): rows whose tallies spell out a written number (tally-rows.json) come once more a round, number hidden.
    hidden = []
    if os.environ.get("HIDE") == "1" and os.environ.get("ROW") in ("1", "2", "3"):
        tally = set(json.loads((DATA / "tally-rows.json").read_text()))
        # tally-bad.json (looked at by eye, 16 Dec): most of the marks are outside the picture, or there are none: the answer cannot be counted from it.
        tally -= set(json.loads((DATA / "tally-bad.json").read_text()))
        # tally-ok-full.json (looked at 17 Dec): 15 of those whose marks are all there in the whole-row picture.
        if os.environ.get("ROW") == "3":
            tally |= set(json.loads((DATA / "tally-ok-full.json").read_text()))
        hidden = [dict(e, hide=True) for e in ours if e["key"] in tally]
        # HIDE_BIG (1): lessons for 20 or more marks come this many times a round (big tallies are most of the total off).
        hidden += [e for e in hidden if int(str(e["sheet"]).strip()) >= 20] * (
            int(os.environ.get("HIDE_BIG", "1")) - 1
        )
        print("counting lessons a round:", len(hidden), flush=True)
    # HARD=N (ROW=3): boxes of cards without a spreadsheet where the old readers disagreed, typed by eye (out/hard/lessons.json), N times a round. Never tested on.
    if int(os.environ.get("HARD", "0")):
        # HARDFILES=lessons.json,lessonsc.json adds later batches; unset = lessons.json only, as before
        hard = [
            e
            for f in os.environ.get("HARDFILES", "lessons.json").split(",")
            for e in json.loads((ROOT / "out" / "hard" / f).read_text())
        ]
        hidden += hard * int(os.environ["HARD"])
        print("hard boxes typed by eye:", len(hard), "x", os.environ["HARD"], flush=True)

    def mark_lessons():
        """MARKS=N: about N new lessons a round (see marked), only from training boxes every old reader got right (clean-boxes.json)."""
        n = int(os.environ.get("MARKS", "0"))
        if not n:
            return []
        v = lambda e: int(str(e["sheet"]).strip())
        out = []
        for _ in range(n):
            kind = random.choice(("struck", "struck", "mark", "one", "one", "gone"))
            e = random.choice(clean2 if kind in ("one", "mark") or random.random() < 0.5 else easy)
            if kind == "gone" and v(e) == 1:
                continue  # a crossed-out 1 looks like an 11 or a tally
            o = (
                random.choice(ones)
                if kind == "one"
                else random.choice(clean2 if random.random() < 0.5 else many)
                if kind == "struck"
                else None
            )
            l = dict(
                e,
                marks=kind,
                strip=random.choice(easy)["file"],
                sheet=str({"gone": 0, "one": 100 + v(e)}.get(kind, v(e))),
                **({"other": o} if o else {}),
            )
            if marked(l) is not None:
                out.append(l)
        # The owner's rule: a number written in the box wins over the tallies. NUMWINS=N: half with tally marks before the number in the box, half the
        # plain box, each beside some other row's tally column. Not for numbers of only 1s (they look like tallies), nor one stroke before a number (1xx).
        wins = [e for e in easy + clean2 if set(str(e["sheet"]).strip()) - {"1"} and is_digits(e)]
        print("boxes for number-wins lessons:", len(wins), flush=True)
        for _ in range(int(os.environ.get("NUMWINS", "0"))):
            e = random.choice(wins)
            k = random.choice((2, 2, 3, 3, 4, 4, 4))
            strip = random.choice(tallied if random.random() < 0.7 else easy)["file"]
            l = (
                dict(e, strip=strip)
                if random.random() < 0.5
                else dict(e, marks="beside", strokes=random.choices(thin, k=k), strip=strip)
            )
            if not l.get("marks") or marked(l) is not None:
                out.append(l)
        # SUMS=N: the same tallies counted out in the box and then their number ("||||/ | 6" is 6). TICKS=N: a short stray mark before a number.
        made = len(out)
        low = [e for e in easy if 2 <= v(e) <= 8 and is_digits(e)]
        for _ in range(int(os.environ.get("SUMS", "0"))):
            n2 = random.choice(sorted({v(q) for q in low}))
            e = random.choice([q for q in low if v(q) == n2])
            l = dict(
                e,
                marks="beside",
                sum=n2,
                strokes=random.choices(thin, k=n2 if n2 < 5 else n2 - 1),
                strip=random.choice(easy)["file"],
            )
            if marked(l) is not None:
                out.append(l)
        for _ in range(int(os.environ.get("TICKS", "0"))):
            l = dict(
                random.choice(clean2 if random.random() < 0.7 else many),
                marks="tick",
                other=random.choice(thin),
                strip=random.choice(easy + tallied)["file"],
            )
            if marked(l) is not None:
                out.append(l)
        if len(out) > made:
            print("sum and tick lessons:", len(out) - made, flush=True)
        # STACK=N: tally marks across the top of the box, the written number under them (the number wins). PLUS=N: "a+b" in the box, the answer is a+b.
        made = len(out)
        one = [e for e in easy + clean2 if v(e) < 10 and is_digits(e)]
        for _ in range(int(os.environ.get("STACK", "0"))):
            k = random.choice((3, 4, 4, 5, 6, 7, 8, 9))
            l = dict(
                random.choice(wins),
                marks="beside",
                stack=True,
                strokes=random.choices(thin, k=k),
                strip=random.choice(tallied + easy)["file"],
                **({"sum": -1} if k > 4 else {}),
            )
            if marked(l) is not None:
                out.append(l)
        for _ in range(int(os.environ.get("PLUS", "0"))):
            pick = lambda: random.choice(
                [q for q in one if v(q) == random.choice(sorted({v(q) for q in one}))] or one
            )
            e, o = pick(), pick()
            l = dict(
                e, marks="plus", other=o, sheet=str(v(e) + v(o)), strip=random.choice(easy)["file"]
            )
            if marked(l) is not None:
                out.append(l)
        if len(out) > made:
            print("stack and plus lessons:", len(out) - made, flush=True)
        return out

    def crowd_lessons():
        """CROWD=N / CROWD_ROWS=N (with ROW=3, MORE_ROWS=1): N rows of tallies put together, N real rows with the number wiped, new ones each round."""
        n, r = int(os.environ.get("CROWD", "0")), int(os.environ.get("CROWD_ROWS", "0"))
        return steps_mod().crowd(ours, r, n) if n or r else []

    if int(os.environ.get("MARKS", "0")):
        lists = json.loads((DATA / "clean-boxes.json").read_text())
        ok_keys, two = set(lists["empty"]), set(lists["two"])
        easy = [e for e in ours if e["key"] in ok_keys]
        clean2 = [e for e in ours if e["key"] in two and ink_of(e) is not None]
        easy = [e for e in easy if ink_of(e) is not None]
        many = [e for e in easy if str(e["sheet"]).strip() != "1"]
        ones = [e for e in easy if str(e["sheet"]).strip() == "1"]
        thin = [e for e in ones if (lambda d: d.shape[1] < 0.4 * d.shape[0])(ink_of(e)[0])]
        rows = set(json.loads((DATA / "tally-rows.json").read_text()))
        tallied = [e for e in ours if e["key"] in rows]
        print(
            "clean boxes for mark lessons:",
            len(easy),
            "two-digit",
            len(clean2),
            "ones",
            len(ones),
            flush=True,
        )
    eval_only = os.environ.get("EVAL_ONLY") == "1"
    print(
        f"{name}: ours {len(ours)} ({len(big)} of 100+, {big_rep} extra), public {len(public)}, held out {len(test)}",
        flush=True,
    )

    proc = AutoProcessor.from_pretrained(name)
    model = (
        (
            LightOnOcrForConditionalGeneration
            if "LightOnOCR" in name
            else AutoModelForImageTextToText
        )
        .from_pretrained(name, dtype=DT, use_kernels=False)
        .to(dev)
    )
    if (
        os.environ.get("CHECKPOINT", "1" if "PaddleOCR" in name else "0") in ("1", "half")
    ):  # recompute layers in the backward pass: far less GPU memory (PaddleOCR-VL needs it; it breaks GLM-OCR)
        model.gradient_checkpointing_enable(gradient_checkpointing_kwargs={"use_reentrant": False})
        model.enable_input_require_grads()
        if (
            os.environ.get("CHECKPOINT") == "half"
        ):  # every other layer is kept in memory: faster, more memory
            for m in [
                m
                for m in model.modules()
                if getattr(m, "gradient_checkpointing", False) and hasattr(m, "mlp")
            ][::2]:
                m.gradient_checkpointing = False
    if eval_only:
        from peft import PeftModel

        src = ROOT / "out" / "models" / f"trocr-{os.environ['SRC']}-h{args.half}" / "lora"
        model = PeftModel.from_pretrained(model, str(src))
        print("read with", src, flush=True)
    elif os.environ.get(
        "INIT"
    ):  # INIT=tag: go on training a finished reader (its lora of the same half) instead of starting from the plain one
        from peft import PeftModel

        src = ROOT / "out" / "models" / f"trocr-{os.environ['INIT']}-h{args.half}" / "lora"
        assert (src.parent / "held-out.json").exists() and os.environ["INIT"] != os.environ.get(
            "TAG"
        ), "INIT needs a finished reader and a new TAG"
        model = PeftModel.from_pretrained(model, str(src), is_trainable=True)
        print("goes on from", src, flush=True)
        model.print_trainable_parameters()
    else:
        targets = "all-linear"
        if (
            os.environ.get("FREEZE_VISION") == "1"
        ):  # LoRA only on the text half; the picture half stays as it came
            targets = [
                n
                for n, m in model.named_modules()
                if isinstance(m, torch.nn.Linear)
                and not any(
                    s in n.lower()
                    for s in ("visual", "vision", "lm_head", "mlp1", "projector", "merger")
                )
            ]
        model = get_peft_model(
            model,
            LoraConfig(
                r=int(os.environ.get("RANK", "32")),
                lora_alpha=2 * int(os.environ.get("RANK", "32")),
                lora_dropout=0.05,
                target_modules=targets,
            ),
        )
        model.print_trainable_parameters()
    prompt = next((v for k, v in PROMPTS.items() if k in name), ASK)
    tok = proc.tokenizer if hasattr(proc, "tokenizer") else proc
    pad = tok.pad_token_id if tok.pad_token_id is not None else tok.eos_token_id

    think = (
        {"enable_thinking": False} if "Qwen3.5" in name else {}
    )  # Qwen3.5 would otherwise start every answer with <think>

    def user(img):
        return {
            "role": "user",
            "content": [{"type": "image", "image": img}]
            + ([{"type": "text", "text": prompt}] if prompt else []),
        }

    eos = model.generation_config.eos_token_id
    eos = eos[0] if isinstance(eos, (list, tuple)) else eos if eos is not None else tok.eos_token_id

    def encode(img, answer=None):
        """The question as it is asked at reading time, then the answer and an explicit end token, so the model
        learns where the number stops (without it GLM-OCR read 1 as 1000 and 52 as 5252)."""
        head = proc.apply_chat_template(
            [user(img)],
            add_generation_prompt=True,
            tokenize=True,
            return_dict=True,
            return_tensors="pt",
            **think,
        )
        if answer is None:
            return head
        ans = torch.tensor(
            [tok(answer, add_special_tokens=False).input_ids + [eos]], dtype=head["input_ids"].dtype
        )
        full = dict(head)
        n = ans.shape[1]
        full["input_ids"] = torch.cat([head["input_ids"], ans], 1)
        for k in ("attention_mask",):
            if k in head:
                full[k] = torch.cat([head[k], torch.ones(1, n, dtype=head[k].dtype)], 1)
        for k in ("mm_token_type_ids", "token_type_ids"):
            if k in head:
                full[k] = torch.cat([head[k], torch.zeros(1, n, dtype=head[k].dtype)], 1)
        full["labels"] = torch.cat([torch.full_like(head["input_ids"], -100), ans], 1)
        return full

    def collate(parts):
        # PAD_EXTRA (1): always at least one padding place. A batch of equal-length examples (no padding at all)
        # crashed GLM-OCR on the PC's AMD GPU every time (ZeroDivisionError in its picture positions).
        n = max(p["input_ids"].shape[1] for p in parts) + int(os.environ.get("PAD_EXTRA", "1"))
        b = {}
        for k in parts[0]:
            v = [p[k] for p in parts]
            if k in (
                "input_ids",
                "attention_mask",
                "labels",
                "mm_token_type_ids",
                "token_type_ids",
            ):
                fill = {"input_ids": pad, "labels": -100}.get(k, 0)
                b[k] = torch.cat(
                    [torch.nn.functional.pad(x, (n - x.shape[1], 0), value=fill) for x in v]
                )  # pad on the left
            else:
                b[k] = torch.cat(v)
        return b

    lr = float(os.environ.get("LR", "1e-4"))
    batch = int(os.environ.get("BATCH", "8"))
    rep = int(os.environ.get("OURS_REPEAT", "1"))
    accum = int(os.environ.get("ACCUM", "1"))
    train = [p for p in model.parameters() if p.requires_grad]
    opt = (
        torch.optim.AdamW(train, lr=lr, weight_decay=0.0) if not eval_only else None
    )  # reading only: nothing is trained
    epochs = 0 if eval_only else args.epochs
    plans = []
    for ep in range(epochs):
        items = (
            steps_mod().round_of(ours)
            if os.environ.get("ROW") == "4"
            else ours * rep
            + big * big_rep
            + hidden
            + mark_lessons()
            + crowd_lessons()
            + (random.sample(public, min(per_epoch, len(public))) if public else [])
        )
        random.shuffle(items)
        plans.append(items[:smoke] if smoke else items)
    # SAVE_MIN=15: the training is saved every 15 minutes, so after a shutdown the same job goes on from there (24 Dec; tried: same reader to the last digit).
    save_min = os.environ.get("SAVE_MIN", "15")
    plan_file, save_file_ = out / "resume-plan.pt", out / "resume.pt"
    back = None
    same = (
        {
            k: os.environ.get(k)
            for k in (
                "MODEL",
                "SEED",
                "ROW",
                "HARDFILES",
                "CROWD",
                "CROWD_ROWS",
                "BATCH",
                "ACCUM",
                "LR",
                "RANK",
                "SMOKE",
            )
        }
        | {"half": args.half, "epochs": epochs, "boxes": len(ours)}
        | {k: os.environ[k] for k in ("INIT", "MORE_NEW") if k in os.environ}
    )
    if save_min is not None and not eval_only:
        if save_file_.exists() and plan_file.exists():
            back = torch.load(save_file_, map_location="cpu", weights_only=False)
            if back["same"] != same:
                print("saved training was made with other settings: starting over", flush=True)
                back = None
            else:
                plans = torch.load(plan_file, weights_only=False)
        if back is None:
            save_file_.unlink(missing_ok=True)
            torch.save(plans, str(plan_file) + ".tmp")
            os.replace(str(plan_file) + ".tmp", plan_file)
    gpu = torch.mps if dev == "mps" else torch.cuda if dev == "cuda" else None

    def save_training(ep, at, tot, n):
        torch.save(
            dict(
                same=same,
                ep=ep,
                at=at,
                step=step,
                tot=tot,
                n=n,
                secs=time.time() - T0,
                params=[p.detach().cpu() for p in train],
                opt=opt.state_dict(),
                sched=sched.state_dict(),
                rng=(
                    random.getstate(),
                    torch.get_rng_state(),
                    gpu.get_rng_state().cpu() if gpu else None,
                ),
            ),
            str(save_file_) + ".tmp",
        )
        os.replace(str(save_file_) + ".tmp", save_file_)

    steps = sum(len(p) // batch for p in plans)
    sched = (
        torch.optim.lr_scheduler.OneCycleLR(
            opt, lr, total_steps=max(1, steps // accum), pct_start=0.1
        )
        if opt
        else None
    )
    # Work units for "% done": a training box costs about 3 readings (forward and backward); a reading costs more with beams and views.
    beams = int(os.environ.get("BEAMS", "1"))
    views = int(os.environ.get("VIEWS", "1"))
    train_units = steps * batch * 3
    per_read = views * (1 + 0.5 * (beams - 1))
    all_units = train_units + len(test) * per_read
    gen_args = dict(
        max_new_tokens=160 if os.environ.get("ROW") == "4" else 8,
        do_sample=False,
        num_beams=beams,
        return_dict_in_generate=True,
        output_scores=True,
    )
    ends = model.generation_config.eos_token_id
    ends = set(
        ends
        if isinstance(ends, (list, tuple))
        else [ends if ends is not None else tok.eos_token_id]
    )
    if (
        os.environ.get("DIGITS", "1") == "1"
    ):  # only digit pieces and the end token can be written: no Chinese, LaTeX or tables
        allowed = sorted(
            {
                i
                for i in range(len(tok))
                if (lambda t: t != "" and all(c in "0123456789" for c in t))(
                    tok.decode([i]).strip()
                )
            }
            | ends
        )
        print(f"digits-only reading: {len(allowed)} allowed pieces", flush=True)
        gen_args["prefix_allowed_tokens_fn"] = lambda b, ids: allowed

    spoken = []  # ROW=4: what it counted, step by step

    def read(img):
        x = {k: v.to(dev) for k, v in encode(img).items()}
        if "pixel_values" in x:
            x["pixel_values"] = x["pixel_values"].to(DT)
        g = model.generate(**x, **gen_args)
        seq = g.sequences[0][x["input_ids"].shape[1] :]
        if beams > 1:
            lp = float(g.sequences_scores[0]) * max(
                1, len(seq)
            )  # beam score is per piece: back to the whole answer
        else:
            lp = float(
                model.compute_transition_scores(g.sequences, g.scores, normalize_logits=True)[
                    0
                ].sum()
            )
        said = tok.decode(seq, skip_special_tokens=True)
        if os.environ.get("ROW") == "4":
            spoken.append(said)
            said = steps_mod().total(said)
        return clean(said), float(np.exp(lp))

    # Trial read: one card is read before any training, so a mistake in the reading code stops the job in its first minutes, not after 10 hours.
    if not eval_only:
        keep = random.getstate(), torch.get_rng_state()
        model.eval()
        with torch.no_grad():
            print(
                "trial read works:",
                (test or ours)[0]["key"],
                read(picture((test or ours)[0], False)),
                flush=True,
            )
        random.setstate(keep[0])
        torch.set_rng_state(keep[1])

    step = 0
    if back:
        with torch.no_grad():
            [p.copy_(q.to(p.device, p.dtype)) for p, q in zip(train, back["params"], strict=True)]
        opt.load_state_dict(back["opt"])
        sched.load_state_dict(back["sched"])
        step = back["step"]
        globals()["T0"] = time.time() - back["secs"]
        random.setstate(back["rng"][0])
        torch.set_rng_state(back["rng"][1])
        if gpu and back["rng"][2] is not None:
            gpu.set_rng_state(back["rng"][2])
        print(
            f"going on from the saved training: round {back['ep'] + 1}, step {step} of {steps}",
            flush=True,
        )
    saved_at = time.time()
    for ep, items in enumerate(plans):
        if back and ep < back["ep"]:
            continue
        model.train()
        t0 = time.time()
        tot = n = 0
        first_i = 0
        if back and ep == back["ep"]:
            tot, n, first_i = back["tot"], back["n"], back["at"]
        for i in range(first_i, len(items) - batch + 1, batch):
            cpu = collate(
                [
                    encode(picture(e, True), e.get("answer") or str(e["sheet"]).strip())
                    for e in items[i : i + batch]
                ]
            )
            b = {k: v.to(dev) for k, v in cpu.items()}
            if "pixel_values" in b:
                b["pixel_values"] = b["pixel_values"].to(DT)
            try:
                loss = model(**b).loss
            except Exception:
                print(
                    "crashed at step",
                    n + 1,
                    "on boxes",
                    [(e["key"], str(e["sheet"])) for e in items[i : i + batch]],
                    {
                        k: (
                            tuple(v.shape),
                            v.dtype,
                            v[:, -14:].tolist()
                            if v.dim() == 2 and v.dtype == torch.int64
                            else None,
                        )
                        for k, v in cpu.items()
                    },
                    flush=True,
                )
                raise
            (loss / accum).backward()
            tot += loss.item()
            n += 1
            step += 1
            if step % accum == 0:
                torch.nn.utils.clip_grad_norm_(train, 1.0)
                opt.step()
                opt.zero_grad()
                if step // accum <= steps // accum:
                    sched.step()
                if save_min is not None and time.time() - saved_at >= 60 * float(save_min):
                    save_training(ep, i + batch, tot, n)
                    saved_at = time.time()
            progress(step * batch * 3, all_units, f"training, round {ep + 1} of {epochs}")
        print(
            f"epoch {ep + 1}/{epochs}: loss {tot / max(1, n):.3f}, {time.time() - t0:.0f} s",
            flush=True,
        )
        if not os.environ.get("NO_SAVE"):
            model.save_pretrained(
                out / "lora"
            )  # every round: a stopped long run keeps its last round

    if save_min is not None and not eval_only and epochs:
        opt.zero_grad()
        save_training(
            epochs, 0, 0, 0
        )  # trained: a stop while reading the test does not train again
    model.eval()
    readings = []
    t0 = time.time()
    with torch.no_grad():
        for j, e in enumerate(test):
            first, conf = read(picture(e, False))
            texts = [first]
            for v in range(
                1, views
            ):  # small shifts, crops, contrast and turns, as in training, fixed per box and view
                random.seed(zlib.crc32(f"{e['key']}:{v}".encode()))
                texts.append(read(picture(e, True))[0])
            best = max(set(texts), key=lambda t: (texts.count(t), t == first))
            readings.append(
                {
                    "key": e["key"],
                    "text": best,
                    "sheet": e["sheet"],
                    "text1": first,
                    "conf": round(conf, 4),
                    "agree": round(texts.count(best) / len(texts), 3),
                    "views": texts if views > 1 else None,
                    **({"said": spoken[-1]} if spoken else {}),
                }
            )
            progress(
                train_units + (j + 1) * per_read,
                all_units,
                f"reading test boxes, {j + 1} of {len(test)}",
            )
    (out / "held-out.json").write_text(json.dumps(readings))
    right = sum(1 for r in readings if r["text"] == str(r["sheet"]).strip())
    num = lambda t: int(t) if re.fullmatch(r"\d+", str(t).strip()) else 0
    off = sum(abs(num(r["text"]) - num(r["sheet"])) for r in readings if ok(r))
    print(f"held-out half {args.half}: {right} of {len(readings)} exactly right, total off {off}")
    if views > 1:
        r1 = sum(1 for r in readings if r["text1"] == str(r["sheet"]).strip())
        o1 = sum(
            abs(int(r["text1"] or 0) - int(str(r["sheet"]).strip() or 0)) for r in readings if ok(r)
        )
        sure = [r for r in readings if r["agree"] == 1]
        print(
            f"  one view only: {r1} exactly right, total off {o1}; all {views} views agree on {len(sure)}, "
            f"of those {sum(1 for r in sure if r['text'] == str(r['sheet']).strip())} right"
        )
    print(f"wrote {out}")
    if not eval_only:
        save_file_.unlink(missing_ok=True)
        plan_file.unlink(missing_ok=True)


if __name__ == "__main__":
    try:
        main()
    except BaseException:
        import traceback

        traceback.print_exc()
        sys.stdout.flush()
        sys.stderr.flush()
        os._exit(1)
    sys.stdout.flush()
    os._exit(0)
