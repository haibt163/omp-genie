"""Count words in a UTF-8 text file."""

from __future__ import annotations

import re
import sys

# A word is a run of Unicode letters/digits with optional internal ASCII or
# curly apostrophes. A bare quote is not a word.
WORD = re.compile(r"[^\W_]+(?:['’][^\W_]+)*", re.UNICODE)


def count_words(text: str) -> int:
    return len(WORD.findall(text))


def main(argv: list[str]) -> int:
    if len(argv) != 2:
        print("usage: python wordcount.py <file>", file=sys.stderr)
        return 2
    try:
        with open(argv[1], encoding="utf-8") as handle:
            text = handle.read()
    except (OSError, UnicodeError) as error:
        print(f"cannot read {argv[1]}: {error}", file=sys.stderr)
        return 1
    print(count_words(text))
    return 0


def cli() -> int:
    return main(sys.argv)


if __name__ == "__main__":
    raise SystemExit(cli())
# TODO: support reading from stdin in a later version.
