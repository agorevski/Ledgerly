"""Reads what iShares and State Street publish in a fixed form, and the SEC does not have: sectors, ratings, and where a company is based."""
from __future__ import annotations

import csv
import io
import json
import re
import sys
import urllib.error
import urllib.request
from collections import defaultdict
from dataclasses import dataclass, field
from datetime import date, datetime, timedelta
from functools import cache, lru_cache
from urllib.parse import urlsplit

import repo

ISHARES = 'https://www.ishares.com'
ISHARES_LIST = (ISHARES + '/us/product-screener/product-screener-v3.1.jsn?dcrPath=/templatedata/config/product-screener-v3/data/en/'
                'us-ishares/ishares-product-screener-backend-config&siteEntryPassthrough=true')
ISHARES_HOLDINGS = ('https://www.blackrock.com/varnish-api/blk-one01-product-data/product-data/api/v1/get-fund-document?appType=PRODUCT_PAGE'
                    '&appSubType=ISHARES&targetSite=us-ishares&locale=en_US&portfolioId={id}&component=holdings&userType=individual&asOfDate={day:%Y%m%d}')
SPDR_FACTS = 'https://www.ssga.com/library-content/products/factsheets/etfs/us/factsheet-us-en-{ticker}.pdf'

# How these sites write some keys. All others are the labels of the app.
COUNTRY_NAMES = {'korea (south)': 'KR', 'korea, republic of': 'KR', 'türkiye': 'TR', 'turkiye': 'TR', 'czechia': 'CZ', 'hong kong sar': 'HK'}
SECTOR_NAMES = {'communication': 'communication-services'}
RATINGS = {'aaa': 'aaa', 'aa': 'aa', 'a': 'a', 'baa': 'bbb', 'bbb': 'bbb', 'ba': 'bb', 'bb': 'bb', 'b': 'b', 'not rated': 'not-rated', 'nr': 'not-rated'}
CASH = {'money market', 'cash', 'futures', 'cash collateral and margins', 'fx', 'forwards', 'swaps'}
# A fact sheet from another quarter would mix two dates in one file.
CLOSE_ENOUGH = timedelta(days=45)


@dataclass
class IssuerTables:
    """Fractions of the whole fund. `country` may also have names that the app has no key for."""
    as_of: str
    sources: list[str]
    tables: dict[str, dict[str, float]] = field(default_factory=dict)
    cost: float | None = None


def _get(url: str) -> bytes | None:
    """None when the site fails. That only leaves questions open, but standard error says why, so that it is not taken for missing data."""
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0 (Ledgerly fund research)'}), timeout=60) as response:
            return response.read()
    except urllib.error.HTTPError as error:
        # iShares has no file for a day without trading, so that is not worth a message.
        if error.code != 404:
            print(f'  {urlsplit(url).hostname} answered {error.code} {error.reason}', file=sys.stderr)
    except (urllib.error.URLError, TimeoutError) as error:
        print(f'  {urlsplit(url).hostname} could not be reached: {getattr(error, "reason", error)}', file=sys.stderr)
    return None


@cache
def _keys_by_label(dimension: str, others: tuple) -> dict[str, str]:
    return {label.casefold(): key for key, label in repo.labels(dimension).items()} | dict(others)


def country_key(name: str) -> str | None:
    return _keys_by_label('country', tuple(COUNTRY_NAMES.items())).get(name.strip().casefold())


def sector_key(name: str) -> str | None:
    return _keys_by_label('sector', tuple(SECTOR_NAMES.items())).get(name.strip().casefold())


@lru_cache(maxsize=64)
def tables_for(ticker: str, fund_name: str, day: str) -> IssuerTables | None:
    """The issuer's own tables for the day of the holdings report, or None. A site that fails only leaves its questions open."""
    ticker, wanted = ticker.upper(), date.fromisoformat(day)
    if re.search(r'\bishares\b', fund_name, re.IGNORECASE):
        return _ishares(ticker, wanted)
    if re.search(r'\b(spdr|state street)\b', fund_name, re.IGNORECASE):
        return _spdr(ticker, wanted)
    return None


# --- iShares ---

@cache
def _ishares_products() -> dict[str, dict]:
    data = _get(ISHARES_LIST)
    try:
        return {p['localExchangeTicker']: p for p in json.loads(data or b'{}').values() if p.get('localExchangeTicker')}
    except (ValueError, AttributeError):
        return {}


def _ishares(ticker: str, day: date) -> IssuerTables | None:
    product = _ishares_products().get(ticker)
    if not product:
        return None
    # A month may end at a weekend, when there is no holdings file.
    for back in range(4):
        url = ISHARES_HOLDINGS.format(id=product['portfolioId'], day=day - timedelta(days=back))
        if (data := _get(url)) and (parsed := parse_ishares(data.decode('utf-8-sig', 'replace'))):
            as_of, tables = parsed
            if timedelta(0) <= day - date.fromisoformat(as_of) <= timedelta(days=4):
                return IssuerTables(as_of, [ISHARES + product['productPageUrl'], url], tables)
    return None


def parse_ishares(text: str) -> tuple[str, dict[str, dict[str, float]]] | None:
    rows = list(csv.reader(io.StringIO(text)))
    head = next((i for i, row in enumerate(rows) if {'Sector', 'Location', 'Asset Class', 'Market Value'} <= set(row)), None)
    stated = next((row[1] for row in rows[:head] if len(row) > 1 and row[0].startswith('Fund Holdings as of')), None) if head else None
    if not head or not stated:
        return None
    columns = rows[head]
    try:
        as_of = datetime.strptime(stated.strip(), '%b %d, %Y').date().isoformat()
    except ValueError:
        return None
    # The weights in the file are rounded, so that the many small holdings of a large fund count as nothing. The values are exact.
    items = []
    for row in rows[head + 1:]:
        if len(row) == len(columns):
            item = dict(zip(columns, row, strict=True))
            try:
                items.append((item, float(item['Market Value'].replace(',', ''))))
            except ValueError:
                continue
    total = sum(value for _, value in items)
    if total <= 0:
        return None
    sectors, countries = defaultdict(float), defaultdict(float)
    for item, value in items:
        weight = value / total
        kind = item['Asset Class'].strip().casefold()
        if kind in CASH:
            continue
        # A bond's sector, such as Treasury, is not a sector of companies.
        if kind == 'equity' and (sector := sector_key(item['Sector'])):
            sectors[sector] += weight
        countries[country_key(item['Location']) or item['Location'].strip()] += weight
    return (as_of, {'sector': dict(sectors), 'country': dict(countries)}) if countries else None


# --- State Street ---

def _spdr(ticker: str, day: date) -> IssuerTables | None:
    url = SPDR_FACTS.format(ticker=ticker.lower())
    if not (data := _get(url)) or not data.startswith(b'%PDF'):
        return None
    from pypdf import PdfReader
    parsed = parse_spdr('\n'.join(page.extract_text() for page in PdfReader(io.BytesIO(data)).pages), ticker)
    if not parsed or abs(day - date.fromisoformat(parsed[0])) > CLOSE_ENOUGH:
        return None
    return IssuerTables(parsed[0], [url], parsed[1], parsed[2])


def parse_spdr(text: str, ticker: str) -> tuple[str, dict[str, dict[str, float]], float | None] | None:
    stated = re.search(r'As of (\d\d)/(\d\d)/(\d{4})', text)
    if not stated or not re.search(rf'\b{re.escape(ticker)}\b', text):
        return None
    month, day, year = stated.groups()
    tables = {}
    for dimension, heading, key_of in (('sector', r'Sector weights', sector_key), ('creditQuality', r'Quality Breakdown', lambda n: RATINGS.get(n.casefold()))):
        rows = _table(text, heading)
        keys = [key_of(name) for name, _ in rows]
        # A row that is not understood could belong to any key, so the whole table is then left to a reader.
        if rows and all(keys):
            sums = defaultdict(float)
            for key, (_, value) in zip(keys, rows, strict=True):
                sums[key] += value / 100
            tables[dimension] = dict(sums)
    # What holders pay after a fee waiver, as in the prospectus data (sec_filings.read_cost).
    cost = re.search(r'Net Expense Ratio \(%\)\s+(\d*\.\d+)', text) or re.search(r'Gross Expense Ratio \(%\)\s+(\d*\.\d+)', text)
    return f'{year}-{month}-{day}', tables, round(float(cost[1]) / 100, 8) if cost else None


def _table(text: str, heading: str) -> list[tuple[str, float]]:
    """The rows under a heading, each with a name and a number at the end, up to the first other line."""
    found = re.search(heading + r'[^\n]*Weight \(%\)[^\n]*\n', text, re.IGNORECASE)
    rows = []
    for line in text[found.end():].splitlines() if found else []:
        if not line.strip(' \ufeff'):
            continue
        row = re.match(r'\s*([A-Za-z][A-Za-z &-]*?)\s+(\d+\.\d+)\s*$', line.replace('\ufeff', ''))
        if not row:
            break
        rows.append((row[1], float(row[2])))
    return rows
