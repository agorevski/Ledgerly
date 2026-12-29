#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Merge the answers to the open questions into the drafts of gather.py, check them, and save the rows with table.py.

    uv run publish.py VOO MSFT --answers answers.json
    uv run publish.py VOO --dry-run

answers.json holds only what gather.py could not find. A breakdown given here replaces the whole breakdown of the draft:

    {
      "MSFT": { "weights": { "industry": "software" } },
      "VOO":  { "asOf": "2026-09-30", "data_source": ["https://..."], "weights": { "sector": { "financials": 0.114 } } }
    }

The sector follows from the industry of a company, and the region from the countries. Any other field of a fund may be
given too, such as name, sourceUrl, basis, note, expenseRatio and companies.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import repo
import table
from model import Gathered
from notes import CHOSEN, compose, origin
from table import Refused, answered_weights, guard

ANSWERS = table.FIELDS - {'fetchedOn'}


def merge(gathered: Gathered, answer: dict) -> dict:
    fund: dict = json.loads(json.dumps(gathered['draft']))
    is_company = gathered['kind'] == 'company'
    if unknown := set(answer) - ANSWERS:
        raise Refused(f"unknown fields in the answers: {', '.join(sorted(unknown))}")
    table.check_shape(answer)
    table.need_origin(answer, is_company)

    for field in ('name', 'sourceUrl', 'basis', 'note', 'expenseRatio', 'companies'):
        if field in answer:
            fund[field] = answer[field]
    weights = answered_weights(answer, is_company)
    fund['weights'] |= weights
    # One date per row, so the oldest figures decide.
    if dates := [d for d in (fund.get('asOf'), answer.get('asOf')) if d]:
        fund['asOf'] = min(dates)
    fund['data_source'] = list(dict.fromkeys([*fund['data_source'], *(answer.get('data_source') or [])]))
    if not fund.get('sourceUrl') and fund['data_source']:
        fund['sourceUrl'] = fund['data_source'][0]
    if 'note' not in answer and gathered['note']:
        source = origin(answer['data_source']) if answer.get('data_source') else CHOSEN
        order = [*repo.allowed_keys(), 'companies', 'expenseRatio']
        given = {**gathered['given'], **{f: source for f in (*weights, *({'companies', 'expenseRatio'} & set(answer)))}}
        fund['note'] = compose(gathered['note'], {f: given[f] for f in order if f in given and (fund['weights'].get(f) or f in ('companies', 'expenseRatio'))})

    known = repo.allowed_keys()
    fund['weights'] = {d: fund['weights'][d] for d in [*known, *(set(fund['weights']) - set(known))] if fund['weights'].get(d)}
    if not (fund['weights'] or fund.get('companies') or fund.get('expenseRatio') is not None):
        raise Refused('nothing reliable was found, so there is nothing to save')
    return fund


def still_open(gathered: Gathered, answer: dict) -> set[str]:
    """Breakdowns that gather.py could fill only in part, and that nobody answered."""
    fields = set(gathered['questions']) - set(answer.get('weights', {}))
    return fields | ({'region'} if 'country' in fields else set())


def table_for(kind: str, fund: dict) -> str:
    """A draft that gather.py found nothing for does not say what it is, but only a single company is all in one company."""
    companies = list((fund.get('companies') or {}).values())
    single = all(len(rows) == 1 for rows in fund['weights'].values()) and companies == [1] and fund.get('expenseRatio') is None
    return table.STOCKS if kind == 'company' or (kind == 'unknown' and single) else table.FUNDS


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('symbols', nargs='+')
    parser.add_argument('--answers', type=Path, help='a JSON file, kept outside the repository')
    parser.add_argument('--local', action='store_true', help="for a plan's own code that looks like a ticker: keep it out of the app")
    parser.add_argument('--allow-loss', action='store_true', help='let the new row have fewer or less complete breakdowns than the existing one')
    parser.add_argument('--dry-run', action='store_true', help='print the rows and save nothing')
    args = parser.parse_args()
    answers = json.loads(args.answers.read_text(encoding='utf-8')) if args.answers else {}
    if not isinstance(answers, dict):
        parser.error('the answers must be an object with a symbol for each fund')
    symbols = [s.strip().upper() for s in args.symbols]
    if stray := set(answers) - set(symbols):
        parser.error(f"answers.json has symbols that were not named: {', '.join(sorted(stray))}")

    failed = False
    for symbol in symbols:
        try:
            if not repo.SYMBOL.fullmatch(symbol) or not isinstance(answers.get(symbol, {}), dict):
                raise Refused('is not a usable symbol with an object of answers')
            source = repo.draft_path(symbol)
            if not source.exists():
                raise Refused('there is no draft. Run gather.py first')
            try:
                gathered: Gathered = json.loads(source.read_text(encoding='utf-8'))
            except json.JSONDecodeError as error:
                raise Refused(f'the draft cannot be read ({error}). Run gather.py again') from error
            if gathered['draft']['fetchedOn'] != date.today().isoformat():
                raise Refused('the draft is from another day. Run gather.py again')
            answer = answers.get(symbol, {})

            def change(old: dict | None, _: str | None) -> tuple[dict, str]:
                fund = merge(gathered, answer)
                guard(fund, old, args.allow_loss, still_open(gathered, answer))
                return fund, table_for(gathered['kind'], fund)

            result = table.save(symbol, change, local=args.local, dry_run=args.dry_run)
            if args.dry_run:
                print(json.dumps(result, ensure_ascii=False, indent=1))
                continue
            row = result['row']
            parts = [d for d in repo.allowed_keys() if any(c == d or c.startswith(f'{d}:') for c in row)]
            print(f"saved    {result['table']}: {symbol}{' (local)' if 'local' in row else ''}  figures from {row['asOf']}, has {', '.join(parts) or 'no breakdowns'}")
        except Refused as error:
            failed = True
            print(f'REFUSED  {symbol}: {error}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
