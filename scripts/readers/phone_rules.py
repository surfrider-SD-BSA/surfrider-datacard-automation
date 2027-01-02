"""The phone's whole answer for one cleanup, in one place: from what the readers say to the number and whether a person looks. Nothing older is used (now8.py's list still leans on the vote of 24 Dec).
This file is what the app's TypeScript is tested against. A box is a dict:
  reads  {reader: (number, sureness)}: always clean2 and count; the other eight only when those two do not settle it
  tally  (number, sureness) read with the written number covered, in EVERY box (without it on settled boxes one mistake gets past the person: oceanbeach-9.06:3:18)
  copy, row   what the untuned reader copies from the box and from the whole row ('' when not read)
  writein     the row is a write-in row; slash = the card has "/" in every empty row and this is one of them (0)
"""

import re

import odd

VOTE = ("more", "count", "full", "hard", "crowd", "bigrow", "soup", "clean2")
DOUBT = ("marks", "full", "hard", "bigrow", "soup", "crowd", "soup4")
TALLY = ("more", "count", "marks", "full", "hard", "bigrow", "soup")
SURE, CAP = 0.995, 40
FAINT_SHOW, FAINT_LINE = 0.45, 0.01
NOTHING_THERE = 0.2  # light marks the first two readers call nothing: no look up to this
AGAIN_ASK, AGAIN_SURE = 0.0025, 0.99  # the second look at light pencil (1 Jan 2027)
WORTH_A_LOOK = 0.02  # tallies and odd marks the readers are surer of are not shown


def ask_again(b):
    """Whether the reader taught on light pencil looks at a box: not where there is surely nothing."""
    v, sure = b["reads"]["clean2"]
    return bool(b.get("faint")) and not b.get("slash") and (v > 0 or 1 - sure > AGAIN_ASK)


def second_look(b, ours):
    """How sure that reader is of our number, None where it was not asked. It never changes the number."""
    if not b.get("again") or not ask_again(b):
        return None
    return b["again"][1] if b["again"][0] == ours else 0


def number(s):
    s = str(s or "").strip()
    return int(s) if re.fullmatch(r"\d{1,4}", s) else 0


digits_only = lambda t: (
    re.fullmatch(r"[0-9]+", t) is not None
)  # not a circled 6: the app sees it the same way


def settled(b):
    (a, x), (c, y) = b["reads"]["clean2"], b["reads"]["count"]
    return a == c and min(x, y) >= SURE


def vote(r):
    def top(who):
        s = {}
        for n in who:
            s[r[n][0]] = s.get(r[n][0], 0) + max(r[n][1], 0.01)
        return max(s, key=lambda v: (s[v], -v))

    best = top(VOTE)
    small = [n for n in VOTE if r[n][0] < 1000]
    return top(small) if best >= 1000 and small else best  # 1,000 or more is never believed


def says_none(b):
    """ "N/A" in the box: nothing of this was found (saysNone in the app)."""
    return bool(re.search(r"^n\s*[/\\|]\s*a\s*\.?$", odd.clean(b.get("copy") or ""), re.I))


def answer(b):
    if b.get("slash") or says_none(b):
        return 0
    r = b["reads"]
    if settled(b) or b.get("faint"):
        return r[
            "clean2"
        ][
            0
        ]  # faint: no dark number in the box. Six of the eight were never taught such rows and call them empty (light-rule.py, 31 Dec)
    u = vote(r)
    m, sure = r["marks"]
    if sure >= 0.95 and m < u and (m == 0 or str(u).endswith(str(m))):
        u = m  # the marks reader is sure the box is empty, or that there is no such digit in front
    c = (b.get("tally") or (0, 0))[0]
    return c if c > 0 and c != u and sum(r[n][0] == c for n in TALLY) >= 3 else u


def share(r, who, ours):
    return sum(1 - r[n][1] if r[n][0] == ours else max(r[n][1], 0.5) for n in who) / len(who)


MD = re.compile(r"```(?:markdown)?|\\[a-z]+|[{}$]")


def word(t):
    t = MD.sub(" ", t)
    if re.search(r"[√✓✔☑]", t) or t.strip() in ("V", "v"):
        return True
    return any(
        not re.fullmatch(r"[IiLlTtHhMmWwNnUuVvOoSsZz]+", w) for w in re.findall(r"[A-Za-z]{3,}", t)
    ) or bool(re.search(r"\d\s*[A-Za-z]{3,}", t))


def strokes(t, ours):
    t = t.replace("```markdown", "").replace("```", "").strip()
    if ours < 2 or re.search(r"[02-9]", t) or re.sub(r"[\s|/\\lI1\-_.,()#H]", "", t):
        return False
    return not (digits_only(t) and int(t) == ours)


def copied(b, o):
    """The copies as the app has them (checksFor): a box it does not ask for reads as our own number, a row as nothing."""
    (a, x), (c, y) = b["reads"]["clean2"], b["reads"]["count"]
    sure, same, light = settled(b), a == c and min(x, y) >= 0.95, b.get("faint")
    row = b["writein"] or (o > 0 if light else not (sure or (same and a < 10)))
    return str(o) if sure or (light and same) else b["copy"], b["row"] if row else ""


def plus(t):
    """A plus sign, but not a crossed tally at the edge of the box ("+111 33")."""
    return "+" in t and "plus" in odd.why(
        re.sub(r"(\d\s*)?\+\s*1+(?!\d)", lambda m: m[0] if m[1] else " ", t)
    )


def light_note(copy):
    """A sum or a note in the handwriting of a row in light pencil (lightNote in the app): tallies are copied as 11, 12.11, 14+1 or 000, a speck as "?"."""
    t = re.sub(r"[0-9]+(?:\s*\.\s*[0-9]+)+|\+\s*1+(?![0-9])|(?<![0-9])\s*\?", " ", odd.clean(copy))
    numbers = {
        n
        for n in re.findall(r"(?<![0-9])[0-9]{2,3}(?![0-9])", t)
        if n.strip("01") or n in ("10", "100")
    }
    return bool(odd.box(t) or re.search(r"\bmuch\b", t, re.I) or len(numbers) >= 2)


def always(b, o):
    copy, row = copied(b, o)
    t, r = odd.clean(copy), odd.clean(row)
    c, cc = b.get("tally") or (0, 0)
    digits = re.sub(r"\D", "", t)
    s = str(o)
    # of a box the first two readers settle only a plus sign counts: "10+" read as 10
    if settled(b) and o > 0 and not b.get("faint") and plus(odd.clean(b["copy"])):
        return "sum or note"
    pencil = b.get("faint") and not b["writein"] and o > 0  # its handwriting alone is copied
    if odd.box(t) or (light_note(row) if pencil else "plus" in odd.row(r)):
        return "sum or note"
    if word(copy) and not b["writein"]:
        return "word"
    if o > 0 and digits_only(t) and len(t) == len(s) + 1 and t.endswith(s) and t[0] != "1":
        return "a digit in front"
    if o == 1 and c >= 5 and c != 6 and cc >= 0.9:
        return "one with tallies"
    if 5 <= c <= 15 and o > 0 and c not in (o, o + 5) and cc >= 0.99:
        return "tallies do not fit"
    if o >= 100 and len(digits) <= 1:
        return "100 not in the copy"
    if (digits_only(t) and len(s) > len(t)) or t.upper() in ("X", "XX"):
        return "copy is shorter"


def tallies_say_other(b, o):
    """The two readers that see the tallies best are both very sure of the same other number (talliesSayOther in the app)."""
    (c, x), (m, y) = b["reads"]["count"], b["reads"]["marks"]
    return c == m != o and min(x, y) >= 0.99


def tallyish(b, o):
    t, r = odd.clean(b["copy"]), odd.clean(b["row"])
    c, cc = b.get("tally") or (0, 0)
    digits = re.sub(r"\D", "", t)
    plain = re.sub(r"`+(markdown)?", "", t).strip()
    after = re.sub(r"(?is)^.*?write[- ]?in\)?\s*:?", "", r) if b["writein"] else ""
    return bool(
        strokes(t, o)
        or not digits
        or re.search("[A-Za-z]{2,}", after)
        or (o == 0 and c >= 2 and cc >= 0.9)
        or (o > 0 and c > 0 and c != o and cc >= 0.99)
        or (o > 1 and "11" in t and len(digits) >= 3 and digits != s_(o))
        or (o > 0 and re.search(r"[^\d\s.,|/\\\-_`()IlOo]", plain))
        or re.search(r"[\[\(].*[\]\)]", t)
    )


s_ = str


def mark(b, o):
    t = odd.clean(b["copy"])
    digits = re.sub(r"\D", "", t)
    return bool(
        re.fullmatch(r"\d{1,2}\s*\.\s*", t)
        or len(digits) >= len(str(o)) + 2
        or (o in (11, 111) and set(digits) == {"1"})
        or (o == 0 and re.search("[1-9]", t))
        or (o == 1 and re.fullmatch(r"[1Il|/\\'.\-]", t.strip()))
    )


def in_front(b, ours):
    """A reader is sure of our number with one more digit before it: "~10" is read 210. Not a 1: that is how a stroke of the tally reads."""
    s = str(ours)
    return ours > 0 and any(
        len(str(v)) == len(s) + 1 and str(v).endswith(s) and str(v)[0] != "1" and c >= 0.9
        for v, c in b["reads"].values()
    )


def cleanup(boxes):
    """boxes: {(card, row): box}. Returns {key: number}, {key: why a person looks}."""
    o = {k: answer(b) for k, b in boxes.items()}
    why, line = {}, []
    for k, b in boxes.items():
        if o[k] == 0 and b.get("things"):
            o[k] = b["things"]
            why[k] = "word"
            continue  # "paint roller" and no number: one of each thing
        w = (
            "sum or note"
            if b.get("listed", 0) > 1 and o[k] > 0 and not b["slash"] and b.get("faint")
            else always(b, o[k])
        )  # "duct tape 1, confetti 100" is a sum; with a plain ink number in the box that is the total
        # writing under the last row, or in an "Other" row we call empty (writtenBelow, writtenBeside in the app)
        w = w or ("word" if b.get("below") or (o[k] == 0 and b.get("note")) else None)
        if w:
            why[k] = w
            continue
        if says_none(b):
            continue
        if (b.get("nextdoor") and o[k] > 0) or (
            b.get("cutoff") and (o[k] > 0 or not b.get("faint") or not settled(b))
        ):
            # the next row's number, written over the line (numberNextDoor in the app), or the scan ends in the box
            why[k] = "readers disagree"
            continue
        if settled(b):
            continue
        if b.get("faint"):
            d = share(b["reads"], ("clean2", "count"), o[k])
            if d > FAINT_SHOW:
                if (second_look(b, o[k]) or 0) < AGAIN_SURE:
                    why[k] = "readers disagree"
            elif d > FAINT_LINE and (o[k] > 0 or d > NOTHING_THERE):
                line.append((d, k))
            continue
        d = share(b["reads"], DOUBT, o[k])
        if d > 0.2 or in_front(b, o[k]) or tallies_say_other(b, o[k]):
            why[k] = (
                "readers disagree"  # shown even past the limit, but still takes one of the places below
            )
        two = o[k] >= 10 and any(o.get((k[0], k[1] + s)) == o[k] for s in (-1, 1))
        if (tallyish(b, o[k]) and d > 0.005) or ((mark(b, o[k]) or two) and d > 0.02):
            line.append((share(b["reads"], VOTE, o[k]), k))
    room = max(0, CAP - sum(w != "readers disagree" for w in why.values()))
    for _, k in sorted((x for x in line if x[0] > WORTH_A_LOOK), key=lambda x: -x[0])[:room]:
        why.setdefault(k, "tally or mark")
    for k, b in boxes.items():
        sure = second_look(b, o[k])
        if sure is not None and sure < 0.5 and not says_none(b):
            why.setdefault(k, "readers disagree")
    return o, why
