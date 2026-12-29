"""The Ledgerly side: allowed keys and columns, the app's own check, and drafts. The TypeScript format stays the authority."""
from __future__ import annotations

import json
import os
import re
import subprocess
import time
from contextlib import contextmanager
from functools import cache
from pathlib import Path

ROOT = Path(__file__).resolve().parents[4]
EXPOSURE = ROOT / 'data' / 'exposure'
WORK = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'ledgerly-fund-data'
SYMBOL = re.compile(r'[A-Z0-9][A-Z0-9.-]{0,39}')
# The SEC allows 10 requests a second for each machine. Each slot runs at 2 a second (sec_filings.py), so 3 slots stay well under.
SEC_SLOTS = int(os.environ.get('LEDGERLY_SEC_SLOTS', '3'))
STOCKS_PER_SECOND = 5


def _try_lock(handle) -> bool:
    try:
        if os.name == 'nt':
            import msvcrt
            msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
        else:
            import fcntl
            fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        return True
    except OSError:
        return False


def _claim_slot(folder: Path):
    while True:
        for number in range(SEC_SLOTS):
            handle = (folder / f'slot-{number}.lock').open('w')
            if _try_lock(handle):
                return handle
            handle.close()
        time.sleep(5)


def stock_pace():
    """Waits until the next stock may start, so all processes together start at most STOCKS_PER_SECOND a second."""
    folder = WORK / 'sec-slots'
    folder.mkdir(parents=True, exist_ok=True)
    clock = folder / 'pace.txt'
    with (folder / 'pace.lock').open('a+') as lock:
        while not _try_lock(lock):
            time.sleep(0.01)
        try:
            last = float(clock.read_text())
        except (OSError, ValueError):
            last = 0.0
        wait = last + 1 / STOCKS_PER_SECOND - time.time()
        if wait > 0:
            time.sleep(wait)
        clock.write_text(str(time.time()))


@contextmanager
def sec_slot():
    """Holds one of the machine-wide SEC slots, so agents queue instead of all calling the SEC at once. The lock ends with the process."""
    folder = WORK / 'sec-slots'
    folder.mkdir(parents=True, exist_ok=True)
    handle = _claim_slot(folder)
    try:
        yield
    finally:
        handle.close()


def node(script: str, *args: str, stdin: str = ''):
    """Run a module that prints JSON. `root` is the address of the repository."""
    program = f'const root = {json.dumps(ROOT.as_uri() + "/")};\n{script}'
    done = subprocess.run(['node', '--input-type=module', '-e', program, '--', *args], cwd=ROOT, input=stdin, capture_output=True, encoding='utf-8')
    if done.returncode:
        raise SystemExit(f'Node could not run (22.18 or newer, and npm ci, are needed):\n{done.stderr.strip()}')
    return json.loads(done.stdout)


@cache
def _app_keys() -> dict[str, list[dict]]:
    return node("""const { EXPOSURE_KEYS } = await import(root + 'src/data/exposure-keys.ts')
        console.log(JSON.stringify(EXPOSURE_KEYS))""")


def allowed_keys() -> dict[str, list[str]]:
    return {dimension: [row['key'] for row in rows] for dimension, rows in _app_keys().items()}


def labels(dimension: str) -> dict[str, str]:
    return {row['key']: row['label'] for row in _app_keys()[dimension]}


def industries() -> dict[str, list[str]]:
    """The industries of each sector."""
    sectors, out = {label: key for key, label in labels('sector').items()}, {}
    for row in _app_keys()['industry']:
        out.setdefault(sectors[row['group']], []).append(row['key'])
    return out


@cache
def columns() -> dict[str, list[str]]:
    """The columns of each table, in order."""
    return node("""const { COLUMNS } = await import(root + 'src/data/fund-table.ts')
        console.log(JSON.stringify(COLUMNS))""")


def is_listed(symbol: str) -> bool:
    return node("""const { isListed } = await import(root + 'src/data/exposure-format.ts')
        console.log(JSON.stringify(isListed(process.argv[1])))""", symbol)


def problems(symbol: str, texts: dict[str, str]) -> list[str]:
    """What `npm run check:funds` would say about the row of a symbol, or about a whole table, before it is saved."""
    return node("""const { readTables } = await import(root + 'src/data/fund-table.ts')
        const { readFileSync } = await import('node:fs')
        const now = new Date(), two = (n) => String(n).padStart(2, '0')
        const today = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-')
        const entries = readTables(JSON.parse(readFileSync(0, 'utf8')), today)
        const missing = entries.some((e) => e.symbol === process.argv[1]) ? [] : ['has no row']
        const whole = entries.filter((e) => /^\\w+\\.csv$/.test(e.file)).flatMap((e) => e.problems.map((p) => `${e.file} ${p}`))
        console.log(JSON.stringify([...whole, ...missing, ...entries.flatMap((e) => (e.symbol === process.argv[1] ? e.problems : []))]))""",
                symbol, stdin=json.dumps(texts))


def save_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'.{path.name}.tmp')
    temporary.write_text(text, encoding='utf-8')
    os.replace(temporary, path)


def draft_path(symbol: str) -> Path:
    if not SYMBOL.fullmatch(symbol):
        raise ValueError(f'{symbol!r} is not a usable symbol')
    return WORK / 'drafts' / f'{symbol}.json'
