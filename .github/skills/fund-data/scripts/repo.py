"""The Ledgerly side: allowed keys, reading and writing fund files, and drafts. The TypeScript format stays the authority."""
from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from functools import cache
from pathlib import Path

import yaml

ROOT = Path(__file__).resolve().parents[4]
EXPOSURE = ROOT / 'data' / 'exposure'
WORK = Path(os.environ.get('XDG_CACHE_HOME') or Path.home() / '.cache') / 'ledgerly-fund-data'
SYMBOL = re.compile(r'[A-Z0-9][A-Z0-9.-]{0,39}')
FIELDS = ('symbol', 'name', 'asOf', 'sourceUrl', 'fetchedOn', 'updated_date', 'data_source', 'basis', 'note', 'expenseRatio',
          'weights', 'companies')


def node(script: str, *args: str):
    """Run a module that prints JSON. `root` is the address of the repository."""
    program = f'const root = {json.dumps(ROOT.as_uri() + "/")};\n{script}'
    done = subprocess.run(['node', '--input-type=module', '-e', program, '--', *args], cwd=ROOT, capture_output=True, text=True)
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


def is_listed(symbol: str) -> bool:
    return node("""const { isListed } = await import(root + 'src/data/exposure-format.ts')
        console.log(JSON.stringify(isListed(process.argv[1])))""", symbol)


def problems(symbol: str, text: str, local: bool) -> list[str]:
    """What `npm run check:funds` would say about this file, before it is saved."""
    with tempfile.TemporaryDirectory() as folder:
        target = Path(folder, 'local' if local else '', f'{symbol}.yaml')
        target.parent.mkdir(exist_ok=True)
        target.write_text(text, encoding='utf-8')
        return node("""const { checkFunds } = await import(root + 'tools/check-funds.ts')
            const now = new Date(), two = (n) => String(n).padStart(2, '0')
            const today = [now.getFullYear(), two(now.getMonth() + 1), two(now.getDate())].join('-')
            console.log(JSON.stringify(checkFunds(process.argv[1], today).flatMap((r) => r.errors)))""", folder)


def _numbers(rows: dict | None) -> dict[str, float]:
    return {key: float(value) for key, value in (rows or {}).items()}


def parse_fund(text: str) -> dict:
    # BaseLoader keeps dates and NO (Norway) as text.
    data = yaml.load(text, Loader=getattr(yaml, 'CBaseLoader', yaml.BaseLoader))
    if data.get('expenseRatio'):
        data['expenseRatio'] = float(data['expenseRatio'])
    data['weights'] = {d: _numbers(rows) for d, rows in (data.get('weights') or {}).items()}
    if 'companies' in data:
        data['companies'] = _numbers(data['companies'])
    return data


def path_of(symbol: str, local: bool, folder: Path = EXPOSURE) -> Path:
    if not SYMBOL.fullmatch(symbol):
        raise ValueError(f'{symbol!r} is not a usable symbol')
    return folder / ('local' if local else '') / f'{symbol}.yaml'


def existing_fund(symbol: str) -> dict | None:
    for local in (False, True):
        path = path_of(symbol, local)
        if path.exists():
            return parse_fund(path.read_text(encoding='utf-8'))
    return None


def known_companies() -> list[str]:
    """Every company name in use. Names from funds come first, because those files were written with care for spelling."""
    funds, single = [], []
    for path in sorted(EXPOSURE.glob('*.yaml')):
        rows = parse_fund(path.read_text(encoding='utf-8')).get('companies') or {}
        (funds if len(rows) > 1 else single).extend(rows)
    return funds + single


_PLAIN = re.compile(r"[\w(][\w .,/&+()'%-]*|https://[\w./?=&%:+~-]+|\d{4}-\d{2}-\d{2}T[\d:]+Z")
_AMBIGUOUS = re.compile(r'(?i)y|n|yes|no|on|off|true|false|null|[\d.,_]+(e\d+)?|0[xo]\w+')


def _scalar(value) -> str:
    if isinstance(value, float | int):
        return f'{value:.6f}'.rstrip('0').rstrip('.')
    plain = _PLAIN.fullmatch(value) and value == value.strip() and not _AMBIGUOUS.fullmatch(value)
    return value if plain else json.dumps(value, ensure_ascii=False)


def to_yaml(fund: dict) -> str:
    lines = []
    for field in FIELDS:
        value = fund.get(field)
        if value is None or (field == 'companies' and not value):
            continue
        if field == 'data_source':
            lines += [f'{field}:', *(f'  - {_scalar(v)}' for v in value)]
        elif field == 'companies':
            lines += [f'{field}:', *(f'  {_scalar(k)}: {_scalar(v)}' for k, v in value.items())]
        elif field == 'weights':
            lines.append(f'{field}:' if any(value.values()) else f'{field}: {{}}')
            for dimension, rows in value.items():
                if rows:
                    lines += [f'  {dimension}:', *(f'    {_scalar(k)}: {_scalar(v)}' for k, v in rows.items())]
        else:
            lines.append(f'{field}: {_scalar(value)}')
    return '\n'.join(lines) + '\n'


def save_text(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f'.{path.name}.tmp')
    temporary.write_text(text, encoding='utf-8')
    os.replace(temporary, path)


def draft_path(symbol: str) -> Path:
    if not SYMBOL.fullmatch(symbol):
        raise ValueError(f'{symbol!r} is not a usable symbol')
    return WORK / 'drafts' / f'{symbol}.json'
