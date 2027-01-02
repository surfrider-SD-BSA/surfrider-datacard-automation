"""Is there something at this box that is not just a number or tallies? Then a person looks (owner, 24 Dec): 50+12, 0.5, 50+, +50.
box(text): the box itself as copied by the untuned reader. row(text, label): the whole row, printed label included."""

import re


def clean(t):
    t = re.sub(r"\\textcircled\{([^}]*)\}", r"\1", str(t))
    t = re.sub(r"\\(?:frac|dfrac)\{([^}]*)\}\{([^}]*)\}", r"\1/\2", t)
    t = (
        t.replace("\\pm", "±")
        .replace("\\sim", "~")
        .replace("\\approx", "~")
        .replace("½", "1/2")
        .replace("＋", "+")
    )
    return re.sub(r"\s+", " ", t.replace("$", " ")).strip()


PLUS = re.compile(
    r"\d\s*\+|\+\s*\d|\d\s*t(?![a-z])"
)  # 50+12, 50+, +50 (a lone + is often a crossed tally)
POINT = re.compile(r"(?<![\d.,])\d{1,3}[.][1-9]\d?(?![\d.])|(?<!\d)[.]\s*5(?!\d)")  # 0.5, 1.5, .5
HALF = re.compile(r"(?<!\d)[1-9]\s*/\s*[2-4](?!\d)")  # 1/2
ABOUT = re.compile(r"[?~±≈]\s*\d|\d\s*[?~±≈]|\?|∞|\\infty")  # 20?, ~30, and "so many" in one sign
WORD = re.compile(
    r"\b(?:a lot|alot|lots|many|tons?|about|approx\w*|around|over|more|less|dozens?|hundreds?|half|yards?|ft|feet)\b",
    re.I,
)
# 26 Dec, from every box of the 38k run looked at by eye: how the plain copy spells sums and notes the rules above let through
FIFTY = re.compile(r"(?<![A-Za-z\d])[sS][oO0]\s*[+tT](?![a-z])")  # 50+ copied SO+, SOT, Sot
TIMES = re.compile(
    r"(?<!\d)\d{1,2}0\s*[xX](?![A-Za-z\d])|^[xX=]\s*\d{1,2}0$"
)  # 20+ copied 20x; ~20 copied x20 or =40
RAISED = re.compile(r"[\da-z]\s*\^\s*\{?\+")  # 6 with a small +
OR = re.compile(r"\d\s*(?:or|0r)\s*\d|\d\s*&\s*\d", re.I)  # 4 or 5, 1 & 1
DOZ = re.compile(r"(?<!\d)\d{1,2}\s*d\s*[o0O6][zZ2](?!\d)", re.I)  # 3 doz copied 3d02
OVER = re.compile(
    r"(?<![\d/])(?:\d{2}\s*/\s*\d{1,2}|\d\s*/\s*(?:\d{2}|[2-9]))(?![\d/])"
)  # 20/17, 1/5th


def why(t):
    t = clean(t)
    return [
        n
        for n, r in (
            ("plus", PLUS),
            ("plus", FIFTY),
            ("plus", TIMES),
            ("plus", RAISED),
            ("point", POINT),
            ("half", HALF),
            ("half", OVER),
            ("about", ABOUT),
            ("plus", OR),
            ("plus", DOZ),
            ("word", WORD),
        )
        if r.search(t)
    ]


box = why


def row(t, label=""):
    t = clean(t)
    for w in re.findall(r"[A-Za-z]{2,}|\d+", label):
        t = re.sub(r"\b" + re.escape(w) + r"\b", " ", t, count=1, flags=re.I)
    return why(t)


if __name__ == "__main__":
    for t, want in {
        "50+12": 1,
        "0.5": 1,
        "∞": 1,
        "50+": 1,
        "50 t": 1,
        "12 toys": 0,
        "+50": 1,
        "7+2": 1,
        "12 + 28": 1,
        "1/2": 1,
        "~30": 1,
        "20?": 1,
        "1.5": 1,
        "a lot": 1,
        "$ \\textcircled{7} $": 0,
        "27": 0,
        "111": 0,
        "/": 0,
        "//": 0,
        "+": 0,
        "||||": 0,
        "1111 11": 0,
        "": 0,
        "10": 0,
        "1. 27": 0,
        "$ \\frac{1}{2} $": 1,
        "SOT": 1,
        "so+": 1,
        "SO": 0,
        "20x": 1,
        "=40": 1,
        "= 29": 0,
        "11x": 0,
        "4 or 5": 1,
        "1&1": 1,
        "3d02": 1,
        "20/17": 1,
        "1/5th": 1,
        "1/1": 0,
        "$ e^{+} $": 1,
        "socks 2": 0,
    }.items():
        assert bool(why(t)) == bool(want), (t, why(t))
    print("examples ok")
