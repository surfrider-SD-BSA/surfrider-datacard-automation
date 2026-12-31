"""ROW=4 (train_vlm.py): a reader that only counts the tally marks of a row, out loud: "5 10 15 18". The last number is the count; 0 = no tallies.
The row is shown at about 1.4 times its scanned size (ROW=3 showed it at about half size). A number written in the box never helps it: in lessons
that number is wiped or swapped for another box's, so the only way to the answer is to count. Lessons: real tally rows; tallies of one to four real
rows put together on a row without any (any total, real pen strokes); rows with tallies in the box only; rows with none."""

import json
import os
import random

import numpy as np
import train_vlm as T
from PIL import Image

PW, PH = 1232, 336
J = lambda n: json.loads((T.DATA / n).read_text())
val = lambda e: int(str(e["sheet"]).strip() or 0)


def steps(ns):
    """Counts of the pieces in order -> the running count, a group of five at a time."""
    out, at = [], 0
    for n in ns:
        for i in range(0, n, 5):
            at += min(5, n - i)
            out.append(at)
    return " ".join(map(str, out)) or "0"


def paper(im):
    return int(np.median(np.asarray(im)))


_more = {}


def MORE():
    """Rows of cards without a spreadsheet (unl-full.mjs): the number in the box, five readers sure of it, is the answer to the tallies beside it."""
    if not _more:
        _more.update(json.loads((T.ROOT / "out" / "boxes-full-unl" / "index.json").read_text()))
        if os.environ.get("MORE_NEW") == "1":
            _more.update(
                {e["file"]: e["full"] + ["big"] for e in J("tally-new.json")["rows"]}
            )  # 27 Dec: rows of the 38k run (tally-new.py, tally-new2.py)
    return _more


def parts(e):
    if e["key"].startswith("u-"):
        _, left, right, _, top, lab, bh, *new = MORE()[e["file"]]
        row = Image.open(
            T.ROOT / "out" / ("big/full" if new else "boxes-full-unl") / "png" / e["file"]
        ).convert("L")
        return row, left, right, top, min(bh, row.size[1] - top), max(0, lab)
    row = T.whole(e)
    _, left, right, _, top = T.FULL()[e["file"]]
    bh = min(Image.open(T.path({"key": e["key"], "file": e["file"]})).size[1], row.size[1] - top)
    return row, left, right, top, bh, T.FULL_LABEL(e)


def wipe_box(row, left, right):
    """The box and what sticks out of it past its printed left line, over the whole height."""
    a = np.asarray(row).copy()
    p = int(np.median(a[:, left:right])) if right > left else int(np.median(a))
    lo = max(0, left - 36)
    c = a[:, lo:left]
    pc = int(np.median(a[:, :left]))
    dark = (c < pc - 12).mean(0)
    cut = lo + int(dark.argmax()) + 3 if dark.size and dark.max() > 0.5 else left - 6
    a[:, cut:left] = pc
    a[:, left:right] = p
    return Image.fromarray(a)


_ink = {}


def ink(e, box=False):
    """The tally strokes of a row as darkness, cropped close: from the tally column, or from the box."""
    k = e["key"], box
    if k not in _ink:
        row, left, right, top, bh, lab = parts(e)
        x0, x1 = (left + 5, right - 4) if box else (lab + 4, left - 8)
        y0, y1 = top + max(3, int(bh * 0.06)), top + bh - max(3, int(bh * 0.06))
        a = np.asarray(row, np.float32)[y0:y1, x0:x1]
        _ink[k] = None
        if a.shape[1] > 20 and a.shape[0] > 10:
            d = np.clip(np.median(a) - a, 0, 255)
            d[d < 14] = 0
            on = d > 26
            H, W = on.shape
            full = np.flatnonzero((d > 14).mean(1) > 0.45)
            if ((full > H * 0.14) & (full < H * 0.86)).sum() > 2:
                return None  # one long crossbar: it cannot be told from a printed line
            for y in full:
                d[max(0, y - 1) : y + 2] = 0  # printed row lines
            edge = [
                y
                for y in list(range(0, int(H * 0.14))) + list(range(int(H * 0.86), H))
                if (d[y] > 14).mean() > 0.25
            ]
            d[edge] = 0
            side = [x for x in range(int(W * 0.9), W) if (d[:, x] > 14).mean() > 0.85]
            d[:, side] = 0
            on = d > 26
            xs = np.flatnonzero(on.sum(0) > 1)
            ys = np.flatnonzero(on.sum(1) > 1)
            if len(xs) > 2 and len(ys) > 8:
                _ink[k] = d[ys[0] : ys[-1] + 1, max(0, xs[0] - 1) : xs[-1] + 2]
    return _ink[k]


def plant(e):
    keep = random.getstate()
    random.seed(e["seed"])  # the same drawing every time: what was checked is what is shown
    try:
        return _plant(e)
    finally:
        random.setstate(keep)


def _plant(e):
    """Tallies of e["pieces"] written into the empty row e, left to right, on one line or two; they may run on into a wiped box."""
    row, left, right, top, bh, lab = parts(e)
    r = random.random
    if e.get("wipe"):
        row = wipe_box(row, left, right)
    ds = [ink({"key": k, "file": f}, b) for k, f, b in e["pieces"]]
    if any(d is None for d in ds):
        return None
    ds = [
        d
        * max(
            1.0, min(3.0, random.uniform(55, 130) / max(1.0, float(np.percentile(d[d > 26], 80))))
        )
        for d in ds
    ]  # faint pens shown faint, not lost
    end = (right - 5) if e.get("wipe") and r() < 0.6 else left - 8
    start = (lab + 6) if r() < 0.85 or len(ds) > 2 else max(8, lab - int(60 * r()))
    room = end - start
    a = np.asarray(row, np.float32).copy()
    ks = [min(1.35, bh * (0.62 + 0.3 * r()) / d.shape[0]) for d in ds]
    gap = lambda: random.randint(8, 22)
    wide = lambda q: sum(int(ds[i].shape[1] * ks[i]) + 22 for i in q)
    lines = [list(range(len(ds)))]
    if wide(lines[0]) > room:
        if len(ds) < 2:
            ks = [ks[0] * room / wide(lines[0])]
        else:
            ks = [min(k, bh * 0.5 / d.shape[0]) for k, d in zip(ks, ds)]
            cut = min(range(1, len(ds)), key=lambda c: max(wide(range(c)), wide(range(c, len(ds)))))
            lines = [list(range(cut)), list(range(cut, len(ds)))]
            m = max(map(wide, lines))
            if m > room:
                ks = [k * room / m for k in ks]
        if min(ks) < 0.4:
            return None
    for n, q in enumerate(lines):
        spare = max(0, room - wide(q))
        x = start + int(spare * r()) if len(lines) == 1 else start + int(min(spare, 30) * r())
        for i in q:
            d = ds[i]
            d = np.asarray(
                Image.fromarray(d).resize(
                    (max(3, int(d.shape[1] * ks[i])), max(8, int(d.shape[0] * ks[i]))),
                    Image.BILINEAR,
                )
            )
            h = d.shape[0]
            half = bh // len(lines)
            y = top + n * half + int(max(0, half - h) * r())
            y = max(0, min(y, a.shape[0] - h))
            w = min(d.shape[1], a.shape[1] - x)
            a[y : y + h, x : x + w] -= d[:, :w]
            x += w + gap()
    return Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))


def drawn(e):
    """The whole row with the lesson drawn in."""
    if e.get("pieces"):
        row = plant(e)
    else:
        row, left, right, top, bh, lab = parts(e)
        if e.get("how") == "wipe":
            row = wipe_box(row, left, right)
        elif e.get("how") == "other":
            row = wipe_box(row, left, right)
            o = T.ink_of(e["other"])[0]
            k = min(1.2, bh * 0.75 / o.shape[0], (right - left) * 0.8 / o.shape[1])
            d = np.asarray(
                Image.fromarray(o).resize(
                    (max(2, int(o.shape[1] * k)), max(6, int(o.shape[0] * k)))
                ),
                np.float32,
            )
            a = np.asarray(row, np.float32).copy()
            x = left + int((right - left - d.shape[1]) * random.random())
            y = top + (bh - d.shape[0]) // 2
            a[y : y + d.shape[0], x : x + d.shape[1]] -= d
            row = Image.fromarray(np.clip(a, 0, 255).astype(np.uint8))
        elif e.get("how") == "spill":
            b = Image.new("L", (right - left, bh), paper(row.crop((left, top, right, top + bh))))
            row = wipe_box(row, left, right)
            s, b = T.spill(row.crop((lab, top, left, top + bh)), b)
            row.paste(s, (lab, top))
            row.paste(b, (left, top))
        elif (
            e.get("how") == "boxonly"
        ):  # the writer's own total beside the box is wiped: only the tallies in the box are left
            row = row.copy()
            row.paste(paper(row), (lab + 2, top + 2, left - 4, top + bh - 2))
    return row


def picture(e, augment):
    row = drawn(e)
    if augment:
        w, h = row.size
        row = row.crop((0, random.randint(0, h // 14), w, h - random.randint(0, h // 14)))
        a = np.asarray(row, np.float32) / 255
        a = (a - 0.5) * random.uniform(0.7, 1.4) + 0.5 + random.uniform(-0.12, 0.12)
        row = Image.fromarray((np.clip(a, 0, 1) * 255).astype(np.uint8)).rotate(
            random.uniform(-1, 1), Image.BILINEAR, fillcolor=int(np.clip(np.median(a), 0, 1) * 255)
        )
    return T.fit(row, PW, PH).convert("RGB")


def strokes(e, box=False):
    """About how many upright strokes a level line crosses, at most (two lines of tallies: about half of all strokes)."""
    d = ink(e, box)
    return (
        0
        if d is None
        else int(
            np.percentile(
                (np.diff(np.pad((d > 26).astype(int), ((0, 0), (1, 0))), axis=1) == 1).sum(1), 92
            )
        )
    )


def inside(e):
    """The marks stay within the row: few strokes run over its top or bottom line (those would be cut off when lent to another row)."""
    row, left, right, top, bh, lab = parts(e)
    a = np.asarray(row, np.float32)[:, lab + 4 : left - 8]
    on = a < np.median(a) - 30
    n = max(1, strokes(e))
    runs = lambda y: int((np.diff(np.pad(on[y].astype(int), (1, 0))) == 1).sum())
    edge = lambda y: min(
        (runs(q) for q in range(max(0, y - 3), min(a.shape[0], y + 4)) if on[q].mean() < 0.45),
        default=0,
    )
    return edge(top + int(bh * 0.06)) <= 0.2 * n and edge(top + bh - int(bh * 0.06)) <= 0.2 * n


def in_box(e):
    return strokes(e, True) >= max(4, 0.6 * (val(e) - val(e) // 5)) and not T.is_digits(
        e
    )  # tallies in the box, their total beside it


def bare(e, box=False):
    """Nothing written in the tally column (or in the box)."""
    row, left, right, top, bh, lab = parts(e)
    a = np.asarray(row, np.float32)[
        top + int(bh * 0.15) : top + int(bh * 0.85),
        slice(left + 8, right - 8) if box else slice(lab + 4, left - 8),
    ]
    return (
        a.size > 0
        and float((a < np.median(a) - 30).mean()) < (0.004 if box else 0.0015)
        and (box or (strokes(e) == 0 and float((a < np.median(a) - 13).mean()) < 0.006))
    )  # faint pencil too


_pool = {}


def pool(ours):
    if not _pool:
        rows, bad, whole = (
            set(J("tally-rows.json")),
            set(J("tally-bad.json")),
            set(J("tally-ok-full.json")),
        )
        lists = J("clean-boxes.json")
        clean = lists_clean = set(lists["empty"]) | set(lists["two"])
        only = J("tally-only.json")
        skip = set(J("tally-skip.json"))
        g = lambda f: [e for e in ours if f(e)]
        _pool["real"] = g(
            lambda e: (
                e["key"] in (rows - bad | whole)
                and 0 < val(e) <= 150
                and e["key"] not in skip
                and not in_box(e)
            )
        )
        _pool["give"] = [
            (e, False)
            for e in _pool["real"]
            if e["key"] not in whole and val(e) <= 60 and ink(e) is not None and inside(e)
        ] + [(e, True) for e in g(lambda e: e["key"] in only["box"]) if ink(e, True) is not None]
        _pool["only"] = [dict(e, how="boxonly") for e in g(lambda e: e["key"] in only["box"])] + g(
            lambda e: e["key"] in only["plain"]
        )
        _pool["digits"] = g(
            lambda e: e["key"] in clean and set(str(e["sheet"]).strip()) - {"1"} and T.is_digits(e)
        )
        dig = {e["key"] for e in _pool["digits"]}
        _pool["none"] = g(
            lambda e: (
                e["key"] not in rows
                and e["key"] != "moonlight-7.05:26:74"
                and bare(e)
                and val(e) >= 2
                and (
                    val(e) >= 5
                    or e["key"].split(":")[2] not in {"28", "29", "30", "31", "32", "33"}
                )
                and (
                    e["key"] in dig
                    or (
                        e["key"] in clean
                        and val(e) >= 5
                        and val(e) not in (11, 111)
                        and strokes(e, True) <= 3
                    )
                )
            )
        )
        if (
            os.environ.get("MORE_ROWS") == "1"
        ):  # only for learning, never tested on; they also lend their tallies
            extra = J("tally-more.json")
            _pool["more"] = [dict(e, sheet=str(e["sheet"])) for e in extra["rows"]]
            _pool["none"] += [dict(e, sheet=str(e["sheet"])) for e in extra["none"]]
            lend = set(extra["lend"])
            _pool["give"] += [
                (e, False) for e in _pool["more"] if e["key"] in lend and val(e) <= 60
            ]
            if os.environ.get("MORE_NEW") == "1":
                n2 = [
                    {k: str(e[k]) for k in ("key", "file", "sheet")}
                    for e in J("tally-new.json")["rows"]
                ]
                lend2 = set(J("tally-new.json")["lend"])
                _pool["more"] += n2
                _pool["give"] += [(e, False) for e in n2 if e["key"] in lend2]
        _pool["few"] = g(
            lambda e: (
                e["key"] in lists_clean
                and e["key"] not in rows | skip
                and 1 <= val(e) <= 4
                and strokes(e) == val(e)
                and inside(e)
                and ink(e).shape[1] < 60 * val(e)
            )
        )
        _pool["give"] += [(e, False) for e in _pool["few"][::3]]
        print("tally rows:", {k: len(v) for k, v in _pool.items()}, flush=True)
    return _pool


def round_of(ours):
    """One round of lessons."""
    p = pool(ours)
    out = []
    more = p.get("more", [])
    more = random.sample(more, min(len(more), int(os.environ.get("MORE_N", "1600"))))
    for e in p["real"] + more:
        for _ in range(2 if val(e) >= 20 else 1):
            how = random.choices(("wipe", "other", "spill"), (45, 30, 25))[0]
            out.append(
                dict(
                    e,
                    how=how,
                    answer=steps([val(e)]),
                    **({"other": random.choice(p["digits"])} if how == "other" else {}),
                )
            )
    out += [dict(e, answer=steps([val(e)])) for e in p["only"] for _ in range(3)]
    out += [
        dict(e, answer="0", **({"how": "wipe"} if random.random() < 0.3 else {}))
        for e in random.sample(p["none"], min(len(p["none"]), int(os.environ.get("NONE", "250"))))
    ]
    for e in random.sample(p["few"], min(len(p["few"]), int(os.environ.get("FEW", "150")))):
        how = random.choice(("wipe", "other"))
        out.append(
            dict(
                e,
                how=how,
                answer=steps([val(e)]),
                **({"other": random.choice(p["digits"])} if how == "other" else {}),
            )
        )
    made = 0
    want = int(os.environ.get("PLANTS", "800"))
    for _ in range(want * 4):
        if made >= want:
            break
        gs = random.choices(p["give"], k=random.choice((1, 2, 2, 3, 3, 4, 4, 5)))
        l = dict(
            random.choice(p["none"]),
            pieces=[(g["key"], g["file"], b) for g, b in gs],
            answer=steps([val(g) for g, _ in gs]),
            seed=random.getrandbits(30),
        )
        if random.random() < 0.6:
            l["wipe"] = True
        if plant(l) is not None:
            out.append(l)
            made += 1
    print("lessons this round:", len(out), "of them put together:", made, flush=True)
    return out


def crowd(ours, rows, plants):
    """CROWD_ROWS / CROWD (ROW=3): counting lessons for the reader that says one total. Nothing written in the box: real rows of cards without a spreadsheet
    with the number wiped (half with the last tallies run on into the box), and tallies of 2-5 rows put together, mostly 20 to 120."""
    p = pool(ours)
    out = []
    more = p.get("more", [])
    if "empty" not in p:
        p["empty"] = [e for e in p["none"] if bare(e)]
        print(
            "empty rows to write on:", len(p["empty"]), "of", len(p["none"]), flush=True
        )  # no number or word beside the box
    w = [3 if val(e) >= 40 else 2 if val(e) >= 20 else 1 for e in more]
    for e in random.choices(more, w, k=rows) if more and rows else []:
        out.append(dict(e, steps=1, how=random.choice(("wipe", "spill"))))
    made = 0
    for _ in range(plants * 5):
        if made >= plants:
            break
        gs = random.choices(p["give"], k=random.choice((2, 3, 3, 4, 4, 5)))
        n = sum(val(g) for g, _ in gs)
        if n > 150 or (n < 20 and random.random() < 0.7):
            continue
        l = dict(
            random.choice(p["empty"]),
            steps=1,
            wipe=True,
            pieces=[(g["key"], g["file"], b) for g, b in gs],
            sheet=str(n),
            seed=random.getrandbits(30),
        )
        if plant(l) is not None:
            out.append(l)
            made += 1
    print(
        "crowded tally lessons:",
        len(out),
        "of them put together:",
        made,
        "of 40 or more:",
        sum(val(e) >= 40 for e in out),
        flush=True,
    )
    return out


def total(text):
    n = [int(x) for x in text.split() if x.isdigit()]
    return str(n[-1]) if n else ""
