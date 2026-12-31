#!/usr/bin/env python3
"""One capitalization style for the restaurant names. Never changes spelling, spacing or punctuation.

Main words start with a capital. The small words below don't, unless they start the name or a part of it.
build-restaurants.py uses this. To apply a change here to the current list without rebuilding it, run

    python3 scripts/names.py
"""
import json, pathlib, re

SMALL = {"de", "del", "y", "e", "a", "and", "of", "at", "by", "on", "to"}
ARTICLES = {"el", "la", "los", "las"}  # small only after "de" and "a", as in "Vuelve a la Vida"
# Words with capitals of their own.
FIXED = {word.lower(): word for word in ("TJ", "JJ", "PB", "PQ", "SD", "BC", "USA", "MXN", "II", "SOVA", "Seafood", "Cabron")}
# Names that the rules get wrong: they hold a place's name, a tagline or a brand's own style.
NAMES = {name.lower(): name for name in (
    "Agave Del Mar", "Tamarindo Del Mar", "El Toro Del Cerro", "Mario's de La Mesa",
    "De Los Altos Restaurant", "Ortega's A Mexican Bistro", "Tacos El Trompo A Mexican Tradition",
    "On The Border Mexican Grill & Cantina", "Lourdes Mexican Food To Go",
)}
NAMES["guanatos ll mexican and seafood"] = "Guanatos II Mexican and Seafood"  # typed with two small Ls


def capital(word):
    """Also after D', as in D'Sotos."""
    return re.sub(r"^(d['’])?(\w)", lambda m: (m[1] or "").capitalize() + m[2].upper(), word)


def style_name(name):
    if name.lower() in NAMES:
        return NAMES[name.lower()]
    shouting = name.isupper() and len(re.findall(r"[^\W\d_]{2,}", name)) > 1
    before = None

    def style(match):
        nonlocal before
        word = match[0].lower()
        # A part starts at the beginning and after punctuation such as " - ", "(" or a quotation mark.
        starts = not re.search(r"[\w.,&+'’]\s+$", name[:match.start()])
        after, before = before, word
        if word in FIXED:
            return FIXED[word]
        if not starts and match.end() < len(name) and (word in SMALL or (word in ARTICLES and after in {"de", "a"})):
            return word
        return capital(word if shouting else match[0])

    return re.sub(r"\w+(?:['’]\w+)*", style, name)


def restyle(path):
    places = json.loads(path.read_text(encoding="utf-8"))
    for place in places:
        place["name"] = style_name(place["name"])
    write_places(path, places)


def write_places(path, places):
    places.sort(key=lambda p: (p["name"].lower(), p["address"]))
    lines = ",\n".join(json.dumps(p, ensure_ascii=False, separators=(",", ":")) for p in places)
    path.write_text(f"[\n{lines}\n]\n", encoding="utf-8")


if __name__ == "__main__":
    restyle(pathlib.Path(__file__).resolve().parent.parent / "data" / "restaurants.json")
