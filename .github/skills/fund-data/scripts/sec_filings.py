"""Reads the SEC filings with edgartools: N-PORT and the prospectus for funds, the annual report for companies."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from datetime import date, datetime
from functools import lru_cache

import issuer_files
from holdings import Position, issuer_country
from repo import WORK
from sec_tickers import SecId, Tickers, identity

os.environ.setdefault('EDGAR_LOCAL_DATA_DIR', str(WORK / 'edgar'))
os.environ.setdefault('EDGAR_RATE_LIMIT_PER_SEC', '2')
(WORK / 'edgar').mkdir(parents=True, exist_ok=True)
identity()

from edgar import Company  # noqa: E402  (edgartools reads the settings above when it loads)
from edgar.funds import get_fund_series  # noqa: E402
from edgar.funds.reference import get_fund_reference_data  # noqa: E402
from pandas import to_numeric  # noqa: E402
from rapidfuzz import fuzz, process  # noqa: E402

ANNUAL = ['10-K', '20-F', '40-F']
US_STATES = set('AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA '
                'RI SC SD TN TX UT VT VA WA WV WI WY'.split())
# Below this share of the fund, looking inside a held fund is not worth its requests.
LOOK_THROUGH_FROM = 0.005
LARGE_DERIVATIVES = 0.05
LARGE_FUNDS = 0.1
MAX_DEPTH = 3


def _known(value) -> str | None:
    """N-PORT writes N/A or XX for what does not apply, and zeros for a missing CUSIP."""
    text = str(value or '').strip()
    return None if text.upper() in {'', 'N/A', 'NA', 'XX', 'NONE'} or not text.strip('0') else text


def _tidy(name: str) -> str:
    text = ' '.join(name.replace('(R)', '').replace('®', '').replace('\xa0', ' ').split())
    if text.isupper():
        text = ' '.join(w if len(w) <= 3 and w not in {'INC', 'LTD', 'THE'} else w.capitalize() for w in text.split())
    return text


@dataclass
class FundData:
    name: str
    as_of: str
    positions: list[Position]
    sources: list[str]
    looked_inside: list[str] = field(default_factory=list)
    unmatched: list[dict] = field(default_factory=list)
    hedged: list[str] = field(default_factory=list)
    derivatives: float = 0.0
    # Rows that come ready from the issuer's own files, and the funds they cover.
    issuer: dict[str, dict[str, float]] = field(default_factory=lambda: {'sector': {}, 'country': {}})
    issuer_sources: list[str] = field(default_factory=list)
    own_tables: issuer_files.IssuerTables | None = None


# --- Funds ---

@lru_cache(maxsize=64)
def _series_report(series_id: str):
    filings = get_fund_series(series_id).get_filings(form='NPORT-P', amendments=False)
    return _report(filings)


@lru_cache(maxsize=64)
def _registrant_report(cik: int):
    """For a trust that is one fund, such as SPY, or a closed-end fund. A trust with several funds would be ambiguous."""
    report = _report(Company(cik).get_filings(form='NPORT-P', amendments=False))
    return report if report and not _known(report.general_info.series_id) else None


def _report(filings):
    if not filings:
        return None
    report = filings[0].obj()
    if report:
        report.source = filings[0].homepage_url
    return report


def has_holdings_report(sec: SecId) -> bool:
    return bool(_series_report(sec.series_id) if sec.series_id else _registrant_report(sec.cik))


def read_fund(sec: SecId, tickers: Tickers, inside: dict[str, str]) -> FundData | None:
    """`inside` names a ticker for a held fund that could not be matched: {name in N-PORT: ticker}."""
    report = _series_report(sec.series_id) if sec.series_id else _registrant_report(sec.cik)
    if report is None:
        return None
    info = report.general_info
    name = get_fund_series(sec.series_id).name if sec.series_id else _known(info.series_name) or info.name
    fund = FundData(_tidy(name), info.rep_period_date, [], [])
    _add_positions(fund, report, 1.0, 1, frozenset(), tickers, {k.casefold(): v for k, v in inside.items()}, sec.ticker)
    return fund


def _add_positions(fund: FundData, report, scale: float, depth: int, above: frozenset, tickers: Tickers, inside: dict,
                   ticker: str | None) -> None:
    info = report.general_info
    fund.as_of = min(fund.as_of, info.rep_period_date)
    if report.source not in fund.sources:
        fund.sources.append(report.source)
    net_assets = float(report.fund_info.net_assets or 0) or 1.0
    hedges, other = _derivatives(report, net_assets)
    hedged = hedges > LARGE_DERIVATIVES
    if hedged:
        fund.hedged.append(_tidy(_known(info.series_name) or info.name))
    fund.derivatives += other * scale
    day = date.fromisoformat(info.rep_period_date)
    above = above | {_known(info.series_id) or info.cik}
    # The files of a fund of funds list the funds, not what is in them.
    in_funds = sum(float(i.pct_value or 0) for i in report.investments if i.issuer_category == 'RF' and i.asset_category not in ('STIV', 'RA')) / 100
    placed = in_funds < LARGE_FUNDS and _add_issuer_tables(
        fund, ticker or tickers.of_series(info.series_id), _known(info.series_name) or info.name, info.rep_period_date, scale)

    for item in report.investments:
        if item.is_derivative or item.pct_value is None:
            continue
        share = float(item.pct_value) / 100
        position = Position(
            name=_known(item.name) or _known(item.title) or '', weight=share * scale, asset=item.asset_category, issuer=item.issuer_category,
            country=issuer_country(_known(item.investment_country), _known(item.isin)),
            currency=None if hedged else _known(item.currency_code) or _known(item.currency_conditional_code),
            lei=_known(item.lei), cusip=_known(item.cusip), years=_years(item, day), placed=placed)
        # Funds registered with the SEC are American. Some filers use this code for foreign companies and property trusts too.
        if item.issuer_category == 'RF' and position.country not in (None, 'US'):
            position.issuer = 'CORP'
        if position.issuer != 'RF' or position.is_cash:
            fund.positions.append(position)
            continue
        # A held fund says nothing by itself: its own country is always the United States.
        held = _held_fund(item, tickers, inside) if share * scale >= LOOK_THROUGH_FROM and depth <= MAX_DEPTH else None
        if held is None or _known(held.general_info.series_id) in above:
            fund.unmatched.append({'name': position.name, 'weight': round(position.weight, 4)})
            continue
        fund.looked_inside.append(_tidy(position.name))
        _add_positions(fund, held, share * scale, depth + 1, above, tickers, inside, None)


def _add_issuer_tables(fund: FundData, ticker: str | None, name: str, day: str, scale: float) -> bool:
    """Adds what the issuer publishes about this fund. True when that includes the countries, which are better than those of N-PORT."""
    found = issuer_files.tables_for(ticker, name, day) if ticker else None
    if not found:
        return False
    if scale == 1.0:
        fund.own_tables = found
    used = [d for d in ('sector', 'country') if found.tables.get(d)]
    for dimension in used:
        for key, weight in found.tables[dimension].items():
            fund.issuer[dimension][key] = fund.issuer[dimension].get(key, 0.0) + weight * scale
    if used:
        fund.issuer_sources += [s for s in found.sources if s not in fund.issuer_sources]
        fund.as_of = min(fund.as_of, found.as_of)
    return 'country' in used


def _years(item, day: date) -> float | None:
    end = item.debt_security.maturity_date if item.debt_security else None
    return (end.date() - day).days / 365.25 if isinstance(end, datetime) else None


def _derivatives(report, net_assets: float) -> tuple[float, float]:
    """The size of currency hedges and of all other derivatives, as fractions of the fund. Only amounts in dollars count."""
    hedges = other = 0.0
    for item in report.investments:
        if not item.is_derivative:
            continue
        forward = item.derivative_info.forward_derivative
        if item.asset_category == 'DFE' and forward:
            for currency, amount in ((forward.currency_sold, forward.amount_sold), (forward.currency_purchased, forward.amount_purchased)):
                if currency == 'USD' and amount:
                    hedges += abs(float(amount))
    table = report.derivatives_data()
    if len(table):
        rows = table[(table['asset_category'] != 'DFE') & table['notional_amount'].notna() & table['currency'].isin(['USD'])]
        other = sum(abs(float(n)) for n in rows['notional_amount'])
    return hedges / net_assets, other / net_assets


def _held_fund(item, tickers: Tickers, inside: dict[str, str]):
    """The holdings report of a held fund. The LEI in both reports proves the match; without one, only an exact ticker or name counts."""
    lei = _known(item.lei)
    exact, similar = [], []
    for ticker in (inside.get(item.name.casefold()), _known(item.identifiers.ticker), _known(item.ticker)):
        if ticker and (sec := tickers.local(ticker)) and sec.series_id:
            exact.append(sec.series_id)
    name = item.name.casefold().strip()
    names = _series_names()
    exact += names.get(name, [])
    if lei:
        for match, _, _ in process.extract(name, names.keys(), scorer=fuzz.token_set_ratio, score_cutoff=90, limit=4):
            similar += names[match]
    for series_id in dict.fromkeys(exact + similar):
        report = _series_report(series_id)
        if report is None:
            continue
        theirs = _known(report.general_info.series_lei)
        if (lei and theirs == lei) or (not (lei and theirs) and series_id in exact):
            return report
    return None


@lru_cache(maxsize=1)
def _series_names() -> dict[str, list[str]]:
    names: dict[str, list[str]] = {}
    table = get_fund_reference_data().to_dataframe()[['series_id', 'series_name']].dropna().drop_duplicates()
    for series_id, name in table.itertuples(index=False):
        names.setdefault(str(name).casefold().strip(), []).append(series_id)
    return names


def read_cost(sec: SecId) -> tuple[float, str] | None:
    """The yearly cost of exactly this share class, from the prospectus data, which is labelled with the class id."""
    if not sec.class_id:
        return None
    for filing in get_fund_series(sec.series_id).get_filings(form='485BPOS').head(6):
        data = filing.xbrl()
        if data is None:
            continue
        facts = data.facts.to_dataframe()
        columns = [c for c in facts.columns if c.startswith('dim_')]
        if not columns:
            continue
        own = facts[facts[columns].astype(str).apply(lambda column: column.str.contains(sec.class_id, regex=False)).any(axis=1)]
        # After a fee waiver, if there is one, because that is what holders pay.
        for concept in ('NetExpensesOverAssets', 'ExpensesOverAssets'):
            values = set(to_numeric(own[own['concept'].str.endswith(':' + concept)]['value'], errors='coerce').dropna())
            if len(values) == 1:
                return float(values.pop()), filing.filing_url
    return None


# --- Companies ---

@dataclass
class CompanyData:
    name: str
    as_of: str
    source: str
    form: str
    category: str
    industry_code: str
    country: str | None
    currency: str | None
    business: str


def read_company(sec: SecId) -> CompanyData | None:
    company = Company(sec.cik)
    filings = company.get_filings(form=ANNUAL, amendments=False)
    if not filings:
        return None
    filing = filings[0]
    data = filing.xbrl()
    facts = data.facts.to_dataframe() if data else None
    name = (data.entity_info.get('entity_name') if data else None) or company.name
    return CompanyData(
        name=_tidy(name), as_of=str(filing.period_of_report), source=filing.filing_url, form=filing.form, category=company.business_category or '',
        industry_code=f'SIC {company.sic} {company.industry}' if company.sic else '', country=_office(facts, company), currency=_currency(facts),
        business=_business(filing))


def _office(facts, company) -> str | None:
    """The country of the head office on the cover page. Agents and contacts are listed there too, but carry a dimension."""
    if facts is not None:
        cover = facts[~facts['is_dimensioned'].astype(bool)] if 'is_dimensioned' in facts else facts
        for concept, valid in (('dei:EntityAddressCountry', None), ('dei:EntityAddressStateOrProvince', US_STATES)):
            values = {str(v).strip().upper() for v in cover[cover['concept'] == concept]['value']}
            if len(values) == 1:
                value = values.pop()
                if valid is None:
                    return value
                return 'US' if value in valid else None
            if values:
                return None
    address = company.data.business_address
    return 'US' if address and address.state_or_country in US_STATES else None


def _currency(facts) -> str | None:
    """The reporting currency: the one with total assets for the most dates. A convenience translation covers only one."""
    if facts is None or 'currency' not in facts:
        return None
    assets = facts[facts['concept'].isin(['us-gaap:Assets', 'ifrs-full:Assets'])].dropna(subset=['currency'])
    dates = assets.groupby('currency')['period_key'].nunique().sort_values(ascending=False)
    if len(dates) == 0 or (len(dates) > 1 and dates.iloc[0] == dates.iloc[1]):
        return None
    return str(dates.index[0]).upper()


def _business(filing) -> str:
    """The start of the business description, for the reader who picks the sector."""
    try:
        text = ' '.join(str(getattr(filing.obj(), 'business', '') or '').split())
    except Exception:  # noqa: BLE001  A document that cannot be split into items must not lose the figures.
        text = ''
    return text[:600]

