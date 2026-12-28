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
import csv
import io
import json
import sqlite3
import sys
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from datetime import UTC, date, datetime
from pathlib import Path

import repo
from holdings import regions_of

STOCKS, FUNDS = 'stocks.csv', 'funds.csv'
FIGURES = {'weights', 'companies', 'expenseRatio'}
FIELDS = FIGURES | {'name', 'asOf', 'sourceUrl', 'fetchedOn', 'data_source', 'basis', 'note'}


class Refused(Exception):
    """Nothing was saved for this symbol, and the message says why."""


# Reading


def read_rows(table: str) -> list[dict[str, str]]:
    path = repo.EXPOSURE / table
    try:
        with path.open(encoding='utf-8-sig', newline='') as file:
            rows = list(csv.DictReader(file, strict=True))
    except (OSError, csv.Error) as error:
        raise Refused(f'{table} cannot be read: {error}') from error
    # DictReader puts cells without a column under None, and columns without a cell get None.
    for row in rows:
        if None in row or None in row.values():
            raise Refused(f"{table} has a row with the wrong number of cells ({row.get('symbol')}). Repair it first, see git diff")
    return rows


def _companies(cell: str) -> dict[str, float]:
    pairs = (part.rsplit('=', 1) for part in cell.split(';') if part.strip())
    return {name.strip(): float(weight) for name, weight in pairs}


def to_fund(table: str, row: dict[str, str]) -> dict:
    fund: dict = {f: row[f] for f in ('symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'updated_date', 'basis', 'note') if row.get(f)}
    fund['data_source'] = [s.strip() for s in row.get('data_source', '').split('|') if s.strip()]
    if row.get('expenseRatio'):
        fund['expenseRatio'] = float(row['expenseRatio'])
    fund['weights'] = {}
    if table == STOCKS:
        fund['weights'] = {d: {row[d]: 1.0} for d in repo.allowed_keys() if row.get(d)}
        if row.get('company'):
            fund['companies'] = {row['company']: 1.0}
    else:
        for column, cell in row.items():
            if ':' in column and cell:
                dimension, key = column.split(':', 1)
                fund['weights'].setdefault(dimension, {})[key] = float(cell)
        if row.get('companies'):
            fund['companies'] = _companies(row['companies'])
    return fund


def find(symbol: str) -> tuple[str, dict[str, str]] | None:
    """The table that has a symbol, and its row."""
    for table in (STOCKS, FUNDS):
        for row in read_rows(table):
            if row['symbol'] == symbol:
                return table, row
    return None


def existing_fund(symbol: str) -> dict | None:
    found = find(symbol)
    return to_fund(*found) if found else None


def known_companies() -> list[str]:
    """Every company name in use. Names from funds come first, because those were written with care for spelling."""
    names = [name for row in read_rows(FUNDS) if not row['local'] for name in _companies(row['companies'])]
    return names + [row['company'] for row in read_rows(STOCKS) if row['company']]


# Writing


def _number(value: float) -> str:
    return f'{value:.6f}'.rstrip('0').rstrip('.')


def to_row(table: str, fund: dict, local: bool) -> dict[str, str]:
    """The cells of a fund. Refuses what the table has no place for, rather than losing it."""
    symbol, columns = fund['symbol'], repo.columns()[table]
    row = {f: fund[f] for f in ('symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'updated_date', 'basis', 'note') if fund.get(f)}
    row['local'] = 'yes' if local else ''
    if odd := [s for s in fund['data_source'] if '|' in s]:
        raise Refused(f'a source may not contain "|": {odd[0]}')
    row['data_source'] = ' | '.join(fund['data_source'])
    if fund.get('expenseRatio') is not None:
        row['expenseRatio'] = _number(fund['expenseRatio'])
    weights, companies = {d: rows for d, rows in fund['weights'].items() if rows}, fund.get('companies') or {}
    if table == STOCKS:
        for field, rows in {**weights, 'company': companies}.items():
            if rows and [float(w) for w in rows.values()] != [1.0]:
                raise Refused(f'{table} holds one value for {field}, which counts for all of the company')
            row |= {field: key for key in rows}
    else:
        row |= {f'{d}:{key}': _number(weight) for d, rows in weights.items() for key, weight in rows.items()}
        if odd := [name for name in companies if ';' in name]:
            raise Refused(f'a company name may not contain ";": {odd[0]}')
        row['companies'] = '; '.join(f'{name}={_number(weight)}' for name, weight in companies.items())
    if unknown := [column for column, cell in row.items() if cell and column not in columns]:
        raise Refused(f"{table} has no column for {', '.join(unknown)} ({symbol})")
    return {column: row.get(column, '') for column in columns}


def to_text(table: str, rows: list[dict[str, str]]) -> str:
    columns = repo.columns()[table]
    if unknown := {column for row in rows for column in row} - set(columns):
        raise Refused(f"{table} has unknown columns: {', '.join(sorted(unknown))}. Repair it first, see git diff")
    out = io.StringIO()
    writer = csv.DictWriter(out, columns, restval='', lineterminator='\n')
    writer.writeheader()
    writer.writerows(sorted(rows, key=lambda row: row['symbol']))
    return out.getvalue()


@contextmanager
def locked() -> Iterator[None]:
    """One writer at a time, because every row shares a file and several AI tools may run at once. SQLite's lock works on every
    system, and goes away by itself when a program is stopped."""
    repo.WORK.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(repo.WORK / 'tables.lock', timeout=120, isolation_level=None)) as lock:
        lock.execute('BEGIN EXCLUSIVE')
        yield


Change = Callable[[dict | None, str | None], tuple[dict, str]]


def save(symbol: str, change: Change, *, local: bool = False, dry_run: bool = False) -> dict:
    """Insert or replace the row of one symbol. `change` gets the fund as it is now and its table, and returns both as they should be."""
    with locked():
        found = find(symbol)
        fund, table = change(to_fund(*found) if found else None, found[0] if found else None)
        if found and found[0] != table:
            raise Refused(f'it already has a row in {found[0]}, so it cannot go in {table}')
        fund['updated_date'] = datetime.now(UTC).strftime('%Y-%m-%dT%H:%M:%SZ')
        # A code that was marked as local once stays so, or an unlisted fund could end up in the app.
        row = to_row(table, fund, local or bool(found and found[1]['local']) or not repo.is_listed(symbol))
        texts = {name: to_text(name, [r for r in read_rows(name) if r['symbol'] != symbol] + ([row] if name == table else [])) for name in (STOCKS, FUNDS)}
        if errors := repo.problems(symbol, texts):
            raise Refused('; '.join(errors))
        if not dry_run:
            repo.save_text(repo.EXPOSURE / table, texts[table])
    return {'table': table, 'row': {column: cell for column, cell in row.items() if cell}}


# Rules for every change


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


def guard(fund: dict, old: dict | None, allow_loss: bool, partial: set[str] = frozenset()) -> None:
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
        except (Refused, ValueError, TypeError, AttributeError) as error:
            failed = True
            print(f'REFUSED  {symbol}: {error}')
    return 1 if failed else 0


def show(symbols: list[str]) -> int:
    missing = False
    for symbol in (s.strip().upper() for s in symbols):
        if found := find(symbol):
            print(json.dumps({'table': found[0], **({'local': True} if found[1]['local'] else {}), **to_fund(*found)}, ensure_ascii=False, indent=1))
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
