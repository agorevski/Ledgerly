"""The Ledgerly side: allowed keys and columns, the app's own check, and drafts. The TypeScript format stays the authority."""
from __future__ import annotations

import json
import os
import re
import sqlite3
import subprocess
import time
from collections.abc import Iterator
from contextlib import ExitStack, closing, contextmanager
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
EXPOSURE = ROOT / 'data' / 'exposure'
WORK = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'ledgerly-fund-data'
SYMBOL = re.compile(r'[A-Z0-9][A-Z0-9.-]{0,39}')
# The SEC allows 10 requests a second for each machine. Each slot runs at 2 a second (sec_filings.py), so 3 slots stay well under.
SEC_SLOTS = int(os.environ.get('LEDGERLY_SEC_SLOTS', '3'))
STOCKS_PER_SECOND = 5


@contextmanager
def exclusive(name: str, timeout: float = 600) -> Iterator[sqlite3.Connection]:
    """Holds a lock in WORK that all processes on this machine share. SQLite's lock works on every system, and goes away by itself
    when a program is stopped. Raises sqlite3.OperationalError when another process still holds it after `timeout` seconds."""
    path = WORK / name
    path.parent.mkdir(parents=True, exist_ok=True)
    with closing(sqlite3.connect(path, timeout=timeout, isolation_level=None)) as db:
        db.execute('BEGIN EXCLUSIVE')
        yield db
        if db.in_transaction:
            db.execute('COMMIT')


def stock_pace() -> None:
    """Waits until the next stock may start, so all processes together start at most STOCKS_PER_SECOND a second."""
    with exclusive('sec-slots/pace.db') as db:
        db.execute('CREATE TABLE IF NOT EXISTS pace (last REAL)')
        last = db.execute('SELECT max(last) FROM pace').fetchone()[0] or 0.0
        if (wait := last + 1 / STOCKS_PER_SECOND - time.time()) > 0:
            time.sleep(wait)
        db.execute('DELETE FROM pace')
        db.execute('INSERT INTO pace VALUES (?)', (time.time(),))


@contextmanager
def sec_slot() -> Iterator[None]:
    """Holds one of the machine-wide SEC slots for the whole run, so agents queue instead of all calling the SEC at once."""
    with ExitStack() as held:
        while not _claim_slot(held):
            time.sleep(5)
        yield


def _claim_slot(held: ExitStack) -> bool:
    for number in range(SEC_SLOTS):
        try:
            held.enter_context(exclusive(f'sec-slots/slot-{number}.db', timeout=0))
            return True
        except sqlite3.OperationalError as error:
            if 'locked' not in str(error):
                raise
    return False


def node(script: str, *args: str, stdin: str = ''):
    """Run a module that prints JSON. `root` is the address of the repository."""
    program = f'const root = {json.dumps(ROOT.as_uri() + "/")};\n{script}'
    done = subprocess.run(['node', '--input-type=module', '-e', program, '--', *args], cwd=ROOT, input=stdin, capture_output=True, encoding='utf-8')
    if done.returncode:
        raise SystemExit(f'Node could not run (22.18 or newer, and npm ci, are needed):\n{done.stderr.strip()}')
    return json.loads(done.stdout)


@cache
def _app() -> dict:
    return node("""const { EXPOSURE_KEYS } = await import(root + 'src/data/exposure-keys.ts')
        const { COLUMNS } = await import(root + 'src/data/fund-table.ts')
        console.log(JSON.stringify({ keys: EXPOSURE_KEYS, columns: COLUMNS }))""")


def allowed_keys() -> dict[str, list[str]]:
    return {dimension: [row['key'] for row in rows] for dimension, rows in _app()['keys'].items()}


def labels(dimension: str) -> dict[str, str]:
    return {row['key']: row['label'] for row in _app()['keys'][dimension]}


def industries() -> dict[str, list[str]]:
    """The industries of each sector."""
    sectors, out = {label: key for key, label in labels('sector').items()}, {}
    for row in _app()['keys']['industry']:
        out.setdefault(sectors[row['group']], []).append(row['key'])
    return out


def region_of() -> dict[str, str]:
    """The region of each country that has one."""
    return {row['key']: row['region'] for row in _app()['keys']['country'] if row.get('region')}


def columns() -> dict[str, list[str]]:
    """The columns of each table, in order."""
    return _app()['columns']


def listed(symbols: list[str]) -> set[str]:
    """The symbols that look like listed tickers. A workplace plan's own code does not."""
    return set(node("""const { isListed } = await import(root + 'src/data/exposure-format.ts')
        console.log(JSON.stringify(process.argv.slice(1).filter(isListed)))""", *symbols))


_TODAY = "const { todayISO } = await import(root + 'src/core/dates.ts')\n"


def read_tables() -> list[dict]:
    """Every row of both tables as fund-table.ts reads it: file, symbol, local, fund and problems. A row with problems keeps its fund,
    so that an update can repair it. A table that cannot be read at all is one entry, without a symbol."""
    return node(_TODAY + """const { readTables, TABLES } = await import(root + 'src/data/fund-table.ts')
        const { existsSync, readFileSync } = await import('node:fs')
        const path = (t) => `${process.argv[1]}/${t}`
        const texts = Object.fromEntries(TABLES.filter((t) => existsSync(path(t))).map((t) => [t, readFileSync(path(t), 'utf8')]))
        const missing = TABLES.filter((t) => !(t in texts)).map((t) => ({ file: t, problems: ['does not exist'] }))
        console.log(JSON.stringify([...missing, ...readTables(texts, todayISO(), true)]))""", str(EXPOSURE))


def write_row(table: str, fund: dict, local: bool) -> dict:
    """The new text of a table with the row of a fund put in its place, and the cells of that row. `problems` is what
    `npm run check:funds` would say about the row, or about a whole table, and `refused` what cannot be written at all."""
    return node(_TODAY + """const { putRow, readTables, TABLES } = await import(root + 'src/data/fund-table.ts')
        const { readFileSync } = await import('node:fs')
        const { dir, table, fund, local } = JSON.parse(readFileSync(0, 'utf8'))
        let out
        try { out = putRow(Object.fromEntries(TABLES.map((t) => [t, readFileSync(`${dir}/${t}`, 'utf8')])), table, fund, local) }
        catch (e) { console.log(JSON.stringify({ refused: e.message })) }
        if (out) {
          const entries = readTables(out.texts, todayISO())
          const whole = entries.filter((e) => !e.symbol && TABLES.includes(e.file)).flatMap((e) => e.problems.map((p) => `${e.file} ${p}`))
          const problems = [...whole, ...entries.flatMap((e) => (e.symbol === fund.symbol ? e.problems : []))]
          console.log(JSON.stringify({ text: out.texts[table], row: out.row, problems }))
        }""", stdin=json.dumps({'dir': str(EXPOSURE), 'table': table, 'fund': fund, 'local': local}, allow_nan=False))


def save_text(path: Path, data: str | bytes) -> None:
    """Replaces a file at once, so that a reader never sees half of it."""
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'.{path.name}.tmp')
    temporary.write_bytes(data.encode() if isinstance(data, str) else data)
    os.replace(temporary, path)


def draft_path(symbol: str) -> Path:
    if not SYMBOL.fullmatch(symbol):
        raise ValueError(f'{symbol!r} is not a usable symbol')
    return WORK / 'drafts' / f'{symbol}.json'
