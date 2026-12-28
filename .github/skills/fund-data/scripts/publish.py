#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml==6.0.3"]
# ///
"""Merge the answers to the open questions into the drafts of gather.py, check them, and save the fund files.

    uv run publish.py VOO MSFT --answers answers.json
    uv run publish.py VOO --dry-run

answers.json holds only what gather.py could not find. A breakdown given here replaces the whole breakdown of the draft:

    {
      "MSFT": { "weights": { "industry": "software" } },
      "VOO":  { "asOf": "2026-09-30", "data_source": ["https://..."], "weights": { "sector": { "financials": 0.114 } } }
    }

The sector follows from the industry of a company, and the region from the countries. Any other field of a fund file may be
given too, such as name, sourceUrl, basis, note, expenseRatio and companies.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import UTC, date, datetime
from pathlib import Path

import repo
from holdings import regions_of
from notes import CHOSEN, compose, origin

FIGURES = {'weights', 'companies', 'expenseRatio'}
ANSWERS = FIGURES | {'name', 'asOf', 'sourceUrl', 'data_source', 'basis', 'note'}


class Refused(Exception):
    """The file was not saved, and the message says why."""


def answered_weights(answer: dict, is_company: bool) -> dict[str, dict[str, float]]:
    """The breakdowns of an answer, with what follows from them, so that two of them can never disagree."""
    weights = {d: {rows: 1.0} if isinstance(rows, str) else dict(rows) for d, rows in answer.get('weights', {}).items()}
    if weights.get('country') and 'region' not in weights:
        weights['region'] = regions_of(weights['country'])
    if weights.get('region') and 'country' not in weights:
        raise Refused('the answer has regions without countries. Give both, or "country": {} when the source has none')
    if is_company and weights.get('industry'):
        sectors = {s for s, industries in repo.industries().items() if set(weights['industry']) & set(industries)}
        if len(sectors) != 1:
            raise Refused(f"{', '.join(weights['industry'])} is not one known industry")
        sector = sectors.pop()
        if set(weights.setdefault('sector', {sector: 1.0})) != {sector}:
            raise Refused(f"{', '.join(weights['industry'])} belongs to the sector {sector}, not {', '.join(weights['sector'])}")
    return weights


def merge(gathered: dict, answer: dict) -> dict:
    fund = json.loads(json.dumps(gathered['draft']))
    is_company = gathered['kind'] == 'company'
    if unknown := set(answer) - ANSWERS:
        raise Refused(f"unknown fields in the answers: {', '.join(sorted(unknown))}")
    # Figures need a source. Only the industry and the like of a single company are a choice, based on the filing itself.
    if not is_company and FIGURES & set(answer):
        if not answer.get('data_source'):
            raise Refused('the answers have figures but no data_source')
        if {'weights', 'companies'} & set(answer) and not answer.get('asOf'):
            raise Refused('the answers have figures but no asOf, the date of those figures')

    for field in ('name', 'sourceUrl', 'basis', 'note', 'expenseRatio', 'companies'):
        if field in answer:
            fund[field] = answer[field]
    weights = answered_weights(answer, is_company)
    fund['weights'] |= weights
    # One date per file, so the oldest figures decide.
    if dates := [d for d in (fund.get('asOf'), answer.get('asOf')) if d]:
        fund['asOf'] = min(dates)
    fund['data_source'] = list(dict.fromkeys([*fund['data_source'], *answer.get('data_source', [])]))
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


def still_open(gathered: dict, answer: dict) -> set[str]:
    """Breakdowns that gather.py could fill only in part, and that nobody answered."""
    fields = set(gathered['questions']) - set(answer.get('weights', {}))
    return fields | ({'region'} if 'country' in fields else set())


def guard(fund: dict, old: dict | None, allow_loss: bool, partial: set[str] = frozenset()) -> None:
    """An update must not make a file older or poorer."""
    if not old:
        return
    if old.get('asOf', '') > fund['asOf']:
        raise Refused(f"the existing file has newer figures ({old['asOf']}, not {fund['asOf']})")
    lost = [d for d, rows in old['weights'].items() if rows and (d in partial or not fund['weights'].get(d))]
    lost += [f for f in ('companies', 'expenseRatio') if f in old and not fund.get(f) and fund.get(f) != 0]
    if lost and not allow_loss:
        raise Refused(f"this would drop or weaken {', '.join(lost)} in the existing file. Answer them, or use --allow-loss if the old ones are wrong")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('symbols', nargs='+')
    parser.add_argument('--answers', type=Path, help='a JSON file, kept outside the repository')
    parser.add_argument('--local', action='store_true', help="for a plan's own code that looks like a ticker: save it in data/exposure/local")
    parser.add_argument('--allow-loss', action='store_true', help='let the new file have fewer or less complete breakdowns than the existing one')
    parser.add_argument('--dry-run', action='store_true', help='print the files and save nothing')
    args = parser.parse_args()
    answers = json.loads(args.answers.read_text(encoding='utf-8')) if args.answers else {}
    symbols = [s.strip().upper() for s in args.symbols]
    if stray := set(answers) - set(symbols):
        parser.error(f"answers.json has symbols that were not named: {', '.join(sorted(stray))}")

    failed = False
    for symbol in symbols:
        try:
            source = repo.draft_path(symbol)
            if not source.exists():
                raise Refused('there is no draft. Run gather.py first')
            gathered = json.loads(source.read_text(encoding='utf-8'))
            if gathered['draft']['fetchedOn'] != date.today().isoformat():
                raise Refused('the draft is from another day. Run gather.py again')
            answer = answers.get(symbol, {})
            fund = merge(gathered, answer)
            guard(fund, repo.existing_fund(symbol), args.allow_loss, still_open(gathered, answer))
            fund['updated_date'] = datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')
            local = args.local or not repo.is_listed(symbol)
            text = repo.to_yaml(fund)
            if errors := repo.problems(symbol, text, local):
                raise Refused('; '.join(errors))
            path = repo.path_of(symbol, local)
            if args.dry_run:
                print(f'# {path.relative_to(repo.ROOT)}\n{text}')
                continue
            repo.save_text(path, text)
            print(f"saved    {path.relative_to(repo.ROOT)}  figures from {fund['asOf']}, has {', '.join(fund['weights']) or 'no breakdowns'}")
        except (Refused, ValueError) as error:
            failed = True
            print(f'REFUSED  {symbol}: {error}')
    return 1 if failed else 0


if __name__ == '__main__':
    sys.exit(main())
