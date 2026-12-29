"""Find a ticker's SEC identity in the local copies of the SEC's ticker lists. Needs only Python.

    python3 sec_tickers.py lookup VOO MSFT BRK.B    local first; downloads only when a ticker is missing
    python3 sec_tickers.py refresh                  download now, if the SEC has a newer copy
    python3 sec_tickers.py refresh --references     the same, into the copies in ../references

The copies in ../references come with the repository. Newer ones are downloaded to the cache folder, so that a lookup never
changes the repository. company_tickers.json lists companies and a few trusts; most mutual funds and ETFs are only in
company_tickers_mf.json, with their series and share class.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path

import repo

REFERENCES = Path(__file__).resolve().parent.parent / 'references'
COMPANIES = 'company_tickers.json'
FUNDS = 'company_tickers_mf.json'
VERSIONS = 'company_tickers.versions.json'
URL = 'https://www.sec.gov/files/'


@dataclass(frozen=True)
class SecId:
    ticker: str
    cik: int
    title: str | None = None
    series_id: str | None = None
    class_id: str | None = None


def identity() -> str:
    """The contact the SEC requires. It is the user's own, so it is never stored in the repository."""
    value = os.environ.get('EDGAR_IDENTITY', '').strip()
    if '@' not in value:
        raise SystemExit('Set EDGAR_IDENTITY first, such as: export EDGAR_IDENTITY="Ledgerly fund research <email>"\n'
                         'The SEC requires a contact email. Ask the user which one to use.')
    return value


def normal(ticker: str) -> str:
    """The SEC writes BRK-B where others write BRK.B."""
    return ticker.strip().upper().replace('.', '-')


def _rows(name: str, data: bytes) -> list:
    parsed = json.loads(data)
    return parsed['data'] if name == FUNDS else list(parsed.values())


class Tickers:
    """`folder` gets the downloads. Until it has a list, the copy in `seed` is used."""

    def __init__(self, folder: Path | None = None, opener=urllib.request.urlopen, smallest: int = 1000, seed: Path = REFERENCES):
        self.folder, self.opener, self.smallest, self.seed = folder or repo.WORK / 'sec-tickers', opener, smallest, seed
        self.refreshed = False
        self._index: dict[str, SecId] | None = None
        self._by_series: dict[str, list[str]] | None = None

    def _path(self, name: str) -> Path:
        own = self.folder / name
        return own if own.exists() or not (self.seed / name).exists() else self.seed / name

    def refresh(self) -> list[str]:
        """Download what changed. A broken answer never replaces a good copy. Returns the names of the updated files."""
        versions_file = self._path(VERSIONS)
        versions = json.loads(versions_file.read_text()) if versions_file.exists() else {}
        updated = []
        for name in (COMPANIES, FUNDS):
            headers = {'User-Agent': identity()}
            if self._path(name).exists() and name in versions:
                headers['If-Modified-Since'] = versions[name]
            try:
                with self.opener(urllib.request.Request(URL + name, headers=headers), timeout=60) as response:
                    data, version = response.read(), response.headers.get('Last-Modified')
            except urllib.error.HTTPError as error:
                if error.code == 304:
                    continue
                raise ConnectionError(f'The SEC refused {name}: {error.code} {error.reason}') from error
            except (urllib.error.URLError, TimeoutError) as error:
                raise ConnectionError(f'The SEC could not be reached for {name}: {getattr(error, "reason", error)}. The local copies were kept.') from error
            if len(_rows(name, data)) < self.smallest:
                raise ValueError(f'{name} from the SEC is unexpectedly short, so the old copy was kept')
            repo.save_text(self.folder / name, data)
            versions.pop(name, None)
            if version:
                versions[name] = version
            repo.save_text(self.folder / VERSIONS, json.dumps(versions, indent=2, sort_keys=True) + '\n')
            updated.append(name)
        self.refreshed, self._index, self._by_series = True, None, None
        return updated

    @property
    def index(self) -> dict[str, SecId]:
        if self._index is None:
            if not all(self._path(name).exists() for name in (COMPANIES, FUNDS)):
                self.refresh()
            index = {}
            for row in _rows(COMPANIES, self._path(COMPANIES).read_bytes()):
                index[normal(row['ticker'])] = SecId(row['ticker'], row['cik_str'], title=row['title'])
            # Last, because the exact series and class say more than a company.
            for cik, series, share_class, ticker in _rows(FUNDS, self._path(FUNDS).read_bytes()):
                if ticker:
                    index[normal(ticker)] = SecId(ticker, cik, series_id=series, class_id=share_class)
            self._index = index
        return self._index

    def local(self, ticker: str) -> SecId | None:
        return self.index.get(normal(ticker))

    def of_series(self, series_id: str | None) -> str | None:
        """The ticker of a fund, when it has only one."""
        if self._by_series is None:
            self._by_series = {}
            for sec in self.index.values():
                if sec.series_id:
                    self._by_series.setdefault(sec.series_id, []).append(sec.ticker)
        found = self._by_series.get(series_id or '', [])
        return found[0] if len(found) == 1 else None

    def lookup(self, ticker: str) -> SecId | None:
        """Local first. On a miss, ask the SEC once per run whether it has a newer list."""
        found = self.local(ticker)
        if found is None and not self.refreshed:
            self.refresh()
            found = self.local(ticker)
        return found


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('lookup').add_argument('tickers', nargs='+')
    commands.add_parser('refresh').add_argument('--references', action='store_true', help='update the copies that come with the repository')
    args = parser.parse_args()
    try:
        return run(args)
    except (ConnectionError, ValueError) as error:
        raise SystemExit(str(error)) from error


def run(args: argparse.Namespace) -> int:
    tickers = Tickers(REFERENCES) if getattr(args, 'references', False) else Tickers()
    if args.command == 'refresh':
        print('Updated: ' + (', '.join(tickers.refresh()) or 'nothing, the local copies are current'))
        return 0
    found = {t: tickers.lookup(t) for t in args.tickers}
    print(json.dumps({t: asdict(s) if s else None for t, s in found.items()}, indent=2))
    return 0 if all(found.values()) else 1


if __name__ == '__main__':
    sys.exit(main())
