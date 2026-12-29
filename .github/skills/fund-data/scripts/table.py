#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = []
# ///
"""Show rows of data/exposure/stocks.csv and funds.csv, or insert and update them. Nothing else may write these files.

    uv run table.py show MSFT VOO
    uv run table.py upsert changes.json [--dry-run]
    echo '{"MSFT": {"weights": {"industry": "software"}}}' | uv run table.py upsert -

The JSON has the fields to set for each symbol. A row that exists keeps every field that is not named, and a breakdown that is
named is replaced as a whole. null clears a field or a breakdown. A new row also needs --table stocks or --table funds.
"""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from collections.abc import Callable, Iterator, Set
from contextlib import contextmanager
from datetime import UTC, date, datetime
from pathlib import Path

import repo
from holdings import regions_of

STOCKS, FUNDS = 'stocks.csv', 'funds.csv'
FIGURES = {'weights', 'companies', 'expenseRatio'}
FIELDS = FIGURES | {'name', 'asOf', 'sourceUrl', 'fetchedOn', 'data_source', 'basis', 'note'}


class Refused(Exception):
    """Nothing was saved for this symbol, and the message says why."""


# Reading and writing go through src/data/fund-table.ts, the only definition of the format.


def read() -> list[dict]:
    """Every row of both tables: file, symbol, local, fund and problems."""
    entries = repo.read_tables()
    if broken := [e for e in entries if not e.get('symbol') and e['file'] in (STOCKS, FUNDS)]:
        raise Refused('; '.join(f"{e['file']} {', '.join(e['problems'])}" for e in broken) + '. Repair it first, see git diff')
    return entries


def find(symbol: str, entries: list[dict] | None = None) -> dict | None:
    """The row of a symbol, with `table` as the name of its file."""
    found = next((e for e in entries if e.get('symbol') == symbol), None) if entries is not None else find(symbol, read())
    return found and {**found, 'table': found['file'].split(':')[0]}


def existing_fund(symbol: str, entries: list[dict] | None = None) -> dict | None:
    found = find(symbol, entries)
    return found and found.get('fund')


def known_companies(entries: list[dict]) -> list[str]:
    """Every company name in use. Names from funds come first, because those were written with care for spelling."""
    funds = [name for e in entries if e['file'].startswith(FUNDS) and not e.get('local') for name in (e.get('fund') or {}).get('companies') or {}]
    return funds + [name for e in entries if e['file'].startswith(STOCKS) for name in (e.get('fund') or {}).get('companies') or {}]


@contextmanager
def locked() -> Iterator[None]:
    """One writer at a time, because every row shares a file and several AI tools may run at once."""
    with repo.exclusive('tables.lock', timeout=120):
        yield


Change = Callable[[dict | None, str | None], tuple[dict, str]]


def save(symbol: str, change: Change, *, local: bool = False, dry_run: bool = False) -> dict:
    """Insert or replace the row of one symbol. `change` gets the fund as it is now and its table, and returns both as they should be."""
    with locked():
        found = find(symbol)
        if found and 'fund' not in found:
            raise Refused(f"its row cannot be read: {'; '.join(found['problems'])}. Repair it first, see git diff")
        fund, table = change(found['fund'] if found else None, found['table'] if found else None)
        if found and found['table'] != table:
            raise Refused(f"it already has a row in {found['table']}, so it cannot go in {table}")
        fund['updated_date'] = datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')
        try:
            # A code that was marked as local once stays so, or an unlisted fund could end up in the app.
            written = repo.write_row(table, fund, local or bool(found and found.get('local')))
        except ValueError as error:
            raise Refused(f'has a number that is not finite: {error}') from error
        if errors := [written['refused']] if 'refused' in written else written['problems']:
            raise Refused('; '.join(errors))
        if not dry_run:
            repo.save_text(repo.EXPOSURE / table, written['text'])
    return {'table': table, 'row': {column: cell for column, cell in written['row'].items() if cell}}


# Rules for every change

TEXTS = {'name', 'asOf', 'sourceUrl', 'fetchedOn', 'basis', 'note'}
NEEDED = {'name', 'asOf', 'sourceUrl', 'fetchedOn', 'data_source'}


def _is_number(value) -> bool:
    return isinstance(value, int | float) and not isinstance(value, bool)


def check_shape(answer: dict) -> None:
    """Refuses fields of the wrong kind, before anything works with them. null clears a field that may be empty."""
    for field, value in answer.items():
        if value is None:
            if field in NEEDED:
                raise Refused(f'{field} cannot be cleared')
            continue
        right = {'data_source': isinstance(value, list) and all(isinstance(s, str) for s in value),
                 'expenseRatio': _is_number(value),
                 'companies': isinstance(value, dict) and all(_is_number(w) for w in value.values()),
                 'weights': isinstance(value, dict) and all(rows is None or isinstance(rows, str) or isinstance(rows, dict) and all(_is_number(w) for w in rows.values())
                                                            for rows in value.values())}.get(field, field not in TEXTS or isinstance(value, str))
        if not right:
            raise Refused(f'{field} has the wrong form: {json.dumps(value)[:80]}')



def answered_weights(answer: dict, is_company: bool) -> dict[str, dict[str, float]]:
    """The breakdowns of an answer, with what follows from them, so that two of them can never disagree."""
    weights = {d: {rows: 1.0} if isinstance(rows, str) else dict(rows or {}) for d, rows in (answer.get('weights') or {}).items()}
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


def need_origin(answer: dict, is_company: bool) -> None:
    """Figures need a source. Only the industry and the like of a single company are a choice, based on the filing itself."""
    given = {f for f in FIGURES & set(answer) if answer[f] is not None}
    if is_company or not given:
        return
    if not answer.get('data_source'):
        raise Refused('the answers have figures but no data_source')
    if given - {'expenseRatio'} and not answer.get('asOf'):
        raise Refused('the answers have figures but no asOf, the date of those figures')


def guard(fund: dict, old: dict | None, allow_loss: bool, partial: Set[str] = frozenset()) -> None:
    """An update must not make a row older or poorer."""
    if not old:
        return
    if old.get('asOf', '') > fund['asOf']:
        raise Refused(f"the existing row has newer figures ({old['asOf']}, not {fund['asOf']})")
    lost = [d for d, rows in old['weights'].items() if rows and (d in partial or not fund['weights'].get(d))]
    lost += [f for f in ('companies', 'expenseRatio') if f in old and not fund.get(f) and fund.get(f) != 0]
    if lost and not allow_loss:
        raise Refused(f"this would drop or weaken {', '.join(lost)} in the existing row. Answer them, or use --allow-loss if the old ones are wrong")


def upserted(symbol: str, given: dict, old: dict | None, table: str, allow_loss: bool) -> dict:
    """The old fund with only the given fields changed."""
    if unknown := set(given) - FIELDS:
        raise Refused(f"unknown fields: {', '.join(sorted(unknown))}")
    check_shape(given)
    need_origin(given, table == STOCKS)
    fund = json.loads(json.dumps(old)) if old else {'symbol': symbol, 'data_source': [], 'weights': {}}
    if missing := [f for f in ('name', 'asOf', 'data_source') if not (given.get(f) or fund.get(f))]:
        raise Refused(f"a new row needs {', '.join(missing)}")
    fund |= {field: value for field, value in given.items() if field != 'weights'}
    fund['weights'] |= answered_weights(given, table == STOCKS)
    if old and not allow_loss and (gone := [s for s in old['data_source'] if s not in fund['data_source']]):
        raise Refused(f'data_source is the whole list, and this would drop {gone[0]}. Name it too, or use --allow-loss if nothing comes from it any more')
    if fund.get('sourceUrl') not in fund['data_source'] and 'sourceUrl' not in given:
        fund['sourceUrl'] = fund['data_source'][0]
    if 'fetchedOn' not in given and (not old or {'asOf', 'data_source'} & set(given)):
        fund['fetchedOn'] = date.today().isoformat()
    guard(fund, old, allow_loss)
    return fund


def upsert(changes: dict, args: argparse.Namespace) -> int:
    failed = False
    for name, given in changes.items():
        symbol = name.strip().upper()

        def change(old: dict | None, table: str | None) -> tuple[dict, str]:
            table = f'{args.table}.csv' if args.table else table
            if not table:
                raise Refused('it has no row yet. Say where it goes: --table stocks for a single company, --table funds for anything else')
            return upserted(symbol, given, old, table, args.allow_loss), table

        try:
            if not repo.SYMBOL.fullmatch(symbol) or not isinstance(given, dict):
                raise Refused('is not a usable symbol with an object of fields')
            result = save(symbol, change, local=args.local, dry_run=args.dry_run)
            print(json.dumps(result, ensure_ascii=False, indent=1) if args.dry_run else f"saved    {result['table']}: {symbol}")
        except Refused as error:
            failed = True
            print(f'REFUSED  {symbol}: {error}')
    return 1 if failed else 0


def show(symbols: list[str]) -> int:
    missing, entries = False, read()
    for symbol in (s.strip().upper() for s in symbols):
        if found := find(symbol, entries):
            fund = found.get('fund') or {'problems': found['problems']}
            print(json.dumps({'table': found['table'], **({'local': True} if found.get('local') else {}), **fund}, ensure_ascii=False, indent=1))
        else:
            missing = True
            print(f'{symbol} has no row')
    return 1 if missing else 0


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('show', help='print rows as JSON').add_argument('symbols', nargs='+')
    one = commands.add_parser('upsert', help='insert or update rows')
    one.add_argument('file', help='a JSON file kept outside the repository, or - for standard input')
    one.add_argument('--table', choices=['stocks', 'funds'], help='where a new row goes')
    one.add_argument('--local', action='store_true', help="for a plan's own code that looks like a ticker: keep it out of the app")
    one.add_argument('--allow-loss', action='store_true', help='let the new row have fewer breakdowns or sources than the existing one')
    one.add_argument('--dry-run', action='store_true', help='print the rows and save nothing')
    args = parser.parse_args()
    if args.command == 'show':
        return show(args.symbols)
    changes = json.loads(sys.stdin.read() if args.file == '-' else Path(args.file).read_text(encoding='utf-8'))
    if not isinstance(changes, dict) or not changes:
        parser.error('the JSON must be an object with a symbol for each row')
    return upsert(changes, args)


if __name__ == '__main__':
    try:
        sys.exit(main())
    except (Refused, json.JSONDecodeError, sqlite3.OperationalError) as error:
        sys.exit(f'REFUSED  {error}')
