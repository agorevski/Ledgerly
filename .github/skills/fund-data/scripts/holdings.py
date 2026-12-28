"""Turns a list of holdings into Ledgerly's breakdowns. Only arithmetic: no network and no guesses."""
from __future__ import annotations

import re
from collections import defaultdict
from collections.abc import Iterable
from dataclasses import dataclass

# The MSCI market classification. Argentina and Vietnam are neither developed nor emerging there, so they have no region.
REGIONS = {
    'us': 'US', 'canada': 'CA', 'uk': 'GB', 'japan': 'JP', 'middle-east-developed': 'IL',
    'europe-developed': 'DE FR CH NL SE ES IT DK BE FI NO IE AT PT LU',
    'pacific-developed': 'AU NZ HK SG',
    'emerging-asia': 'CN TW KR IN TH MY ID PH',
    'emerging-americas': 'BR MX CL PE CO',
    'emerging-emea': 'GR PL CZ HU TR ZA SA AE QA KW EG',
}
REGION_OF = {country: region for region, countries in REGIONS.items() for country in countries.split()}

# The country of the only issuer of a currency. The dollar and the euro say nothing, because companies everywhere report in them.
HOME_OF = {'CNY': 'CN', 'TWD': 'TW', 'KRW': 'KR', 'INR': 'IN', 'BRL': 'BR', 'JPY': 'JP', 'CAD': 'CA', 'MXN': 'MX', 'IDR': 'ID', 'THB': 'TH', 'MYR': 'MY',
           'PHP': 'PH', 'ZAR': 'ZA', 'TRY': 'TR', 'ILS': 'IL', 'CLP': 'CL', 'COP': 'CO', 'PEN': 'PE', 'HKD': 'HK', 'SGD': 'SG', 'AUD': 'AU', 'NZD': 'NZ',
           'SEK': 'SE', 'DKK': 'DK', 'NOK': 'NO', 'PLN': 'PL', 'HUF': 'HU', 'CZK': 'CZ'}

GOVERNMENT = {'UST', 'USGA', 'USGSE'}
EQUITY = {'EC', 'EP'}
DEBT = {'DBT', 'STIV', 'LON'}
SLACK = 0.001


@dataclass
class Position:
    """One holding, as a fraction of the whole fund. The codes are those of form N-PORT."""
    name: str
    weight: float
    asset: str | None = None
    issuer: str | None = None
    country: str | None = None
    currency: str | None = None
    lei: str | None = None
    cusip: str | None = None
    years: float | None = None
    # The country comes from the issuer's own table instead.
    placed: bool = False

    @property
    def is_cash(self) -> bool:
        """Repos, and money market funds that hold idle cash or collateral. Treasury bills are not cash here."""
        return self.asset == 'RA' or (self.asset == 'STIV' and self.issuer in (None, 'RF', 'PF', 'OTHER'))

    @property
    def is_debt(self) -> bool:
        return self.asset in DEBT or self.is_asset_backed

    @property
    def is_asset_backed(self) -> bool:
        return (self.asset or '').startswith('ABS')


def issuer_country(reported: str | None, isin: str | None) -> str | None:
    """Some fund companies report Hong Kong for every share traded there, such as Tencent. The ISIN tells where it is registered."""
    return isin[:2].upper() if reported == 'HK' and isin and isin[:2].isalpha() else reported


def office_may_mislead(country: str | None, currency: str | None) -> bool:
    """Alibaba's head office is in Hong Kong and PDD's in Ireland, but both report in yuan and count as Chinese."""
    home = HOME_OF.get(currency or '')
    return bool(country) and ((home is not None and home != country) or (country == 'HK' and home is None))


def regions_of(countries: dict[str, float]) -> dict[str, float]:
    sums = defaultdict(float)
    for country, weight in countries.items():
        if country in REGION_OF:
            sums[REGION_OF[country]] += weight
    return ranked(sums)


def maturity_key(years: float) -> str:
    for limit, key in ((1, '0-1'), (3, '1-3'), (5, '3-5'), (7, '5-7'), (10, '7-10'), (20, '10-20')):
        if years < limit:
            return key
    return '20-plus'


# Not KGaA: Merck KGaA and Merck & Co. are different companies.
_LEGAL = set('inc incorporated corp corporation co company companies ltd limited plc sa nv ag se ab asa oyj spa llc lp bhd tbk '
             'pjsc adr & and'.split())


def clean_name(name: str) -> str:
    """The company without its legal form: `Meta Platforms Inc` is `Meta Platforms`."""
    text = re.sub(r'(?i)\s+A/S$', '', name.strip())
    text = re.sub(r'\s*/.*$|\s*\([^)]*\)$', '', text)
    text = re.sub(r'(?i)\s*[-,]?\s*\b(class|cl|series) [a-c]$|\.com\b', '', text)
    text = re.sub(r'(?i)^the\s+', '', text)
    words = text.replace(',', ' ').split()
    while len(words) > 1 and words[-1].lower().replace('.', '') in _LEGAL:
        words.pop()
    text = ' '.join(words)
    if text.isupper():
        text = ' '.join(w if len(w) <= 3 else w.capitalize() for w in words)
    return text or name.strip()


def _name_key(name: str, loose: bool = False) -> str:
    words = re.sub(r'[^\w& ]', '', clean_name(name).lower()).split()
    while loose and len(words) > 1 and words[-1] in {'holding', 'holdings', 'group'}:
        words.pop()
    return ' '.join(words)


class CompanyNames:
    """Reuses the spelling of the existing files, so that a company adds up across funds and direct shares."""

    def __init__(self, known: Iterable[str] = ()):
        self.exact: dict[str, str] = {}
        self.loose: dict[str, str] = {}
        for name in known:
            self.exact.setdefault(_name_key(name), name)
            self.loose.setdefault(_name_key(name, True), name)

    def __call__(self, name: str) -> str:
        return self.exact.get(_name_key(name)) or self.loose.get(_name_key(name, True)) or clean_name(name)[:80]


def ranked(rows: dict[str, float]) -> dict[str, float]:
    rounded = {key: round(value, 4) for key, value in rows.items()}
    return {k: v for k, v in sorted(rounded.items(), key=lambda row: -row[1]) if v > 0}


def summarise(positions: list[Position], allowed: dict[str, list[str]], names: CompanyNames,
              tables: dict[str, dict[str, float]] | None = None, top: int = 25) -> dict:
    """`weights` and `companies` as in a row of funds.csv, plus what could not be placed. Nothing is scaled up to 100%.
    `tables` has rows that come ready from the issuer, as fractions of the whole fund."""
    sums = {d: defaultdict(float) for d in ('region', 'country', 'sector', 'currency', 'creditQuality', 'maturity')}
    issuers: dict[str, list] = {}
    unplaced, kinds = defaultdict(float), defaultdict(float)
    countries, currencies = set(allowed['country']), set(allowed['currency'])

    for p in positions:
        if p.is_cash:
            kinds['cash'] += p.weight
            continue
        kinds['shares' if p.asset in EQUITY else 'bonds' if p.is_debt else 'other'] += p.weight
        if p.is_asset_backed:
            kinds['assetBacked'] += p.weight
        if p.weight < 0:
            kinds['short'] += p.weight
        if not p.placed:
            (sums['country'] if p.country in countries else unplaced)[p.country or 'not stated'] += p.weight
        if p.currency in currencies:
            sums['currency'][p.currency] += p.weight
        if p.issuer in GOVERNMENT and p.is_debt:
            sums['creditQuality']['us-government'] += p.weight
        # The final date of a mortgage bond says little about when it is repaid.
        if p.asset in DEBT and p.years is not None:
            sums['maturity'][maturity_key(p.years)] += p.weight
        if p.asset in EQUITY and p.issuer != 'RF' and p.name:
            issuer = p.lei or (p.cusip or '')[:6] or _name_key(p.name)
            issuers.setdefault(issuer, [p.name, 0.0])[1] += p.weight

    for sector, weight in (tables or {}).get('sector', {}).items():
        sums['sector'][sector] += weight
    for country, weight in (tables or {}).get('country', {}).items():
        (sums['country'] if country in countries else unplaced)[country] += weight
    for country, weight in sums['country'].items():
        if country in REGION_OF:
            sums['region'][REGION_OF[country]] += weight

    companies = defaultdict(float)
    for name, weight in issuers.values():
        companies[names(name)] += weight

    weights, over = {}, {}
    for dimension, sum_by_key in sums.items():
        rows = ranked(sum_by_key)
        total = sum(rows.values())
        if total > 1 + SLACK:
            over[dimension] = round(total, 4)
        elif rows:
            order = allowed[dimension] if dimension == 'maturity' else rows
            weights[dimension] = {key: rows[key] for key in order if key in rows}
    return {'weights': weights, 'companies': dict(list(ranked(companies).items())[:top]), 'unplaced': ranked(unplaced), 'over': over,
            'kinds': {k: round(v, 4) for k, v in kinds.items()}}
