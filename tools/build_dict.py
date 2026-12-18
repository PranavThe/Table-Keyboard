#!/usr/bin/env python3
"""Build the autocorrect word list (src/words.txt) for the table keyboard.

Sources (download them into one folder first):
  count_1w.txt  - Peter Norvig's word counts from the Google Web Trillion Word Corpus
                  https://norvig.com/ngrams/count_1w.txt
  usa.txt       - https://raw.githubusercontent.com/first20hours/google-10000-english/master/google-10000-english-usa.txt
  usa-ns.txt    - the same list with swear words removed
                  (google-10000-english-usa-no-swears.txt)

The words that are in usa.txt but not in usa-ns.txt are treated as swear words
and left out, so autocorrect never "fixes" a typo into one.

Usage: python3 tools/build_dict.py <folder with the three files>
Writes src/words.txt (one line, most common word first). Run tools/build.py afterwards.
"""
import re
import sys
from pathlib import Path

N_WORDS = 25000

TWO_LETTER = set("""am an as at be by do go he hi if in is it me my no of oh ok on or ow ox so to up us we
ye yo ah eh ha uh um ex tv pc id ma pa mr ms dr vs ad ai uk eu ny la dc pm am""".split())

# Web junk that ranks high in a web corpus but is not something people type in prose.
STOP = set("""www http https html htm php asp aspx cgi org com net edu gov pdf jpg jpeg gif png xml rss url
urls isbn faq faqs usr src img tmp ebay amazon google yahoo msn aol mp3 dvd cd href nbsp ie
inc ltd llc etc aka fyi lol""".split())

CONTRACTIONS = [
    # (word, approximate rank to give it)
    ("don't", 120), ("i'm", 130), ("it's", 140), ("can't", 260), ("i'll", 400), ("didn't", 420),
    ("that's", 300), ("doesn't", 520), ("won't", 600), ("isn't", 700), ("i've", 650), ("you're", 500),
    ("let's", 800), ("there's", 750), ("he's", 900), ("she's", 1000), ("we're", 900), ("they're", 950),
    ("wasn't", 1100), ("aren't", 1300), ("couldn't", 1200), ("wouldn't", 1200), ("shouldn't", 1600),
    ("i'd", 1100), ("you'll", 1400), ("we'll", 1500), ("haven't", 1300), ("hasn't", 2000),
    ("you've", 1800), ("what's", 900), ("who's", 2200), ("where's", 2600), ("weren't", 2400),
    ("they'll", 2600), ("we've", 2400), ("they've", 2800), ("you'd", 2600), ("he'll", 3500),
    ("she'll", 3800), ("it'll", 3000), ("ain't", 3000), ("y'all", 4000),
]


def main():
    src = Path(sys.argv[1])
    out_path = Path(__file__).resolve().parent.parent / "src" / "words.txt"

    usa = set(w.strip() for w in (src / "usa.txt").read_text().split())
    clean = set(w.strip() for w in (src / "usa-ns.txt").read_text().split())
    swears = usa - clean

    words = []
    seen = set()
    for line in (src / "count_1w.txt").read_text().splitlines():
        w = line.split("\t")[0].strip().lower()
        if not re.fullmatch(r"[a-z]+", w) or w in seen:
            continue
        if len(w) == 1 and w not in ("a", "i"):
            continue
        if len(w) == 2 and w not in TWO_LETTER:
            continue
        if len(w) > 16 or w in STOP or w in swears:
            continue
        seen.add(w)
        words.append(w)
        if len(words) >= N_WORDS:
            break

    for w, rank in sorted(CONTRACTIONS, key=lambda x: x[1]):
        words.insert(min(rank, len(words)), w)

    blob = " ".join(words)
    out_path.parent.mkdir(exist_ok=True)
    out_path.write_text(blob + "\n")
    print(f"wrote {len(words)} words ({len(blob)/1024:.0f} KB) to {out_path}; left out {len(swears)} swear words")


if __name__ == "__main__":
    main()
