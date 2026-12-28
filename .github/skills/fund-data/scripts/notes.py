"""Writes the note of a fund file, so that it never credits a figure to the wrong source."""
from __future__ import annotations

from collections.abc import Iterable
from urllib.parse import urlsplit

LIMIT = 300
CHOSEN = 'chosen'
WORDS = {'creditQuality': 'ratings', 'maturity': 'maturities', 'expenseRatio': 'cost', 'marketCap': 'company size'}


def part(text: str, *about: str) -> dict:
    """A sentence. With `about`, it is left out once all of those fields come from somewhere else."""
    return {'text': text, 'about': list(about)}


def origin(sources: Iterable[str]) -> str:
    """Names the documents in a few words: the site of an address, or the start of a description."""
    names = [(urlsplit(s).hostname or '').removeprefix('www.') if s.startswith('https://') else s.split(',')[0][:60].strip() for s in sources]
    return ' and '.join(list(dict.fromkeys(n for n in names if n))[:2])


def _list(fields: list[str]) -> str:
    words = [WORDS.get(f, f) for f in fields]
    text = ', '.join(words[:-1]) + ' and ' + words[-1] if len(words) > 1 else words[0]
    return text[0].upper() + text[1:]


def compose(parts: list[dict], given: dict[str, str]) -> str:
    """`given` says where each field that is not from the main document came from."""
    first, *rest = [p['text'] for p in parts if not p['about'] or set(p['about']) - set(given)]
    by_origin: dict[str, list[str]] = {}
    for field, source in given.items():
        by_origin.setdefault(source, []).append(field)
    credits = []
    for source, fields in by_origin.items():
        verb = ('were' if source == CHOSEN else 'are') if len(fields) > 1 or fields[0] in ('creditQuality', 'maturity', 'companies') else (
            'was' if source == CHOSEN else 'is')
        credits.append(f'{_list(fields)} {verb} ' + ('chosen from its description of the business.' if source == CHOSEN else f'from {source}.'))
    note = ''
    for sentence in [first, *credits, *rest]:
        if len(note) + len(sentence) + 1 <= LIMIT:
            note = f'{note} {sentence}'.strip()
    return note
