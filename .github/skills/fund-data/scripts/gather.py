#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["edgartools==6.8.0", "pyyaml==6.0.3"]
# ///
"""Collect everything the SEC publishes about funds and companies, and list what is still open.

    uv run gather.py VOO MSFT BRK.B
    uv run gather.py --request data/exposure-request-20261228.json
    uv run gather.py VFIFX --inside "Name of a held fund=TICKER"

Nothing is written to the repository. Each draft goes to a cache folder, for publish.py. The report on standard output is JSON.
"""
from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path

import repo
from holdings import REGION_OF, CompanyNames, summarise
from sec_tickers import Tickers

NOTE_LIMIT = 300
# Smaller gaps than this are not worth a question.
WORTH_ASKING = 0.02


def note_of(*sentences: str) -> str:
    """As many whole sentences as fit. The first ones matter most."""
    note = ''
    for sentence in filter(None, sentences):
        if len(note) + len(sentence) + 1 <= NOTE_LIMIT:
            note = f'{note} {sentence}'.strip()
    return note


def percent(share: float) -> str:
    return f'{share * 100:.1f}%'


def fund_draft(symbol: str, data, cost, names: CompanyNames) -> dict:
    result = summarise(data.positions, repo.allowed_keys(), names)
    weights, kinds, unplaced = result['weights'], result['kinds'], result['unplaced']
    questions: dict[str, str] = {}

    def ask(field: str, why: str) -> None:
        questions[field] = f'{questions[field]} {why}' if field in questions else why

    if kinds.get('shares', 0) > WORTH_ASKING:
        ask('sector', f"N-PORT has no sectors. {percent(kinds['shares'])} of the fund is in shares.")
    not_government = kinds.get('bonds', 0) - weights.get('creditQuality', {}).get('us-government', 0)
    if not_government > WORTH_ASKING:
        ask('creditQuality', f'N-PORT has no ratings. {percent(not_government)} of the fund is in bonds not backed by the US government.')
    if (missing := sum(unplaced.values())) > WORTH_ASKING:
        largest = ', '.join(f'{code} {percent(share)}' for code, share in list(unplaced.items())[:4])
        ask('country', f'{percent(missing)} is registered where Ledgerly has no country ({largest}). A country and region table from the issuer is better.')
    invested = sum(kinds.get(k, 0) for k in ('shares', 'bonds', 'other'))
    if data.hedged and invested - sum(weights.get('currency', {}).values()) > WORTH_ASKING:
        ask('currency', f"{', '.join(data.hedged[:3])} hedges its currencies, so the currency of its holdings is not the exposure and was left out.")
    for name in result['over']:
        ask(name, 'The holdings add up to more than 100%, so this was left out.')
    if data.unmatched:
        unmatched = sum(f['weight'] for f in data.unmatched)
        if unmatched > WORTH_ASKING:
            ask('inside', f'Held funds worth {percent(unmatched)} could not be matched. If you know the ticker, run again with --inside "name=TICKER".')
    if cost is None:
        ask('expenseRatio', 'No cost was found for this share class in the prospectus data.')

    calculated = bool(data.looked_inside)
    inside = list(dict.fromkeys(data.looked_inside))
    note = note_of(
        f"Calculated from its SEC holdings report (N-PORT) and those of {len(inside)} fund{'s' * (len(inside) > 1)} it holds." if calculated
        else 'Added up from the holdings in its SEC report (N-PORT).',
        f'Derivatives worth about {percent(data.derivatives)} of the fund are not counted.' if data.derivatives > 0.05 else '',
        f"The funds are {', '.join(inside)}." if calculated else '',
        'Maturities leave out mortgage and asset-backed bonds.' if weights.get('maturity') and kinds.get('assetBacked') else '',
        'Countries are as reported there, usually where the issuer is registered.' if weights.get('country') else '')
    draft = {'symbol': symbol, 'name': data.name, 'asOf': data.as_of, 'sourceUrl': data.sources[0], 'fetchedOn': date.today().isoformat(),
             'data_source': [*data.sources, *([cost[1]] if cost else [])], 'basis': 'calculated' if calculated else None, 'note': note,
             'expenseRatio': cost[0] if cost else None, 'weights': weights, 'companies': result['companies']}
    return {'kind': 'fund', 'status': 'draft', 'draft': draft, 'questions': [{'field': f, 'why': w} for f, w in questions.items()],
            'evidence': {'mix': kinds, 'derivatives': round(data.derivatives, 4), 'unplaced': unplaced, 'unmatched': data.unmatched}}


def company_draft(symbol: str, data, names: CompanyNames) -> dict:
    keys, questions = repo.allowed_keys(), []
    weights = {'sector': {}, 'industry': {}}
    if data.country in keys['country']:
        weights['country'] = {data.country: 1.0}
        if region := REGION_OF.get(data.country):
            weights['region'] = {region: 1.0}
    else:
        questions.append({'field': 'country', 'why': f'The head office on the cover page is {data.country or "not clear"}.'})
    if data.currency in keys['currency']:
        weights['currency'] = {data.currency: 1.0}
    questions.append({'field': 'sector and industry', 'why': 'The SEC does not use GICS. Choose one key each from the business.'})
    note = note_of(f'One company. Figures are from its {data.form} for the period ending {data.as_of}: country is its head office'
                   + (', and currency is the one it reports in.' if 'currency' in weights else '.'))
    draft = {'symbol': symbol, 'name': data.name, 'asOf': data.as_of, 'sourceUrl': data.source, 'fetchedOn': date.today().isoformat(),
             'data_source': [data.source], 'note': note, 'weights': weights, 'companies': {names(data.name): 1.0}}
    return {'kind': 'company', 'status': 'draft', 'draft': draft, 'questions': questions,
            'evidence': {'industryCode': data.industry_code, 'category': data.category, 'business': data.business}}


def needs_source(symbol: str, name: str, why: str) -> dict:
    return {'kind': 'unknown', 'status': 'needs-source', 'questions': [{'field': 'everything', 'why': why}],
            'draft': {'symbol': symbol, 'name': name, 'fetchedOn': date.today().isoformat(), 'data_source': [], 'weights': {}}, 'evidence': {}}


def gather(symbol: str, name: str, tickers: Tickers, names: CompanyNames, inside: dict[str, str]) -> dict:
    # A workplace plan's code is not a ticker, so it is not worth asking the SEC for a newer list.
    sec = tickers.lookup(symbol) if repo.is_listed(symbol) else tickers.local(symbol)
    if sec is None:
        return needs_source(symbol, name, 'Not in the SEC ticker lists. Use the fund manager\'s own documents.')
    import sec_filings as filings
    if fund := filings.read_fund(sec, tickers, inside):
        return fund_draft(symbol, fund, filings.read_cost(sec), names)
    if sec.series_id:
        return needs_source(symbol, name or sec.ticker, 'The fund files no N-PORT report. Money market funds do not. Use the issuer\'s documents.')
    company = filings.read_company(sec)
    if company is None:
        return needs_source(symbol, name or sec.title or symbol, 'No annual report was found in SEC filings. Use the investor pages.')
    if company.category == 'ETF' or 'SIC 6221' in company.industry_code:
        return needs_source(symbol, company.name, 'A trust that holds a commodity or currency, not a company. It has no country, sector or '
                            'company exposure. Its cost, if wanted, is in ' + company.source)
    return company_draft(symbol, company, names)


def requested(args) -> list[tuple[str, str]]:
    rows = [(s, '') for s in args.symbols]
    if args.request:
        rows += [(str(f.get('symbol', '')), str(f.get('name', ''))) for f in json.loads(args.request.read_text(encoding='utf-8'))['funds']]
    return list({symbol.strip().upper(): name for symbol, name in rows}.items())


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('symbols', nargs='*')
    parser.add_argument('--request', type=Path, help='a data/exposure-request-<time>.json file')
    parser.add_argument('--inside', action='append', default=[], metavar='NAME=TICKER', help='the ticker of a held fund that was not matched')
    args = parser.parse_args()
    rows = requested(args)
    if not rows:
        parser.error('name some symbols or a --request file')
    inside = dict(pair.rsplit('=', 1) for pair in args.inside)
    tickers, names, report = Tickers(), CompanyNames(repo.known_companies()), []

    for number, (symbol, name) in enumerate(rows, 1):
        print(f'[{number}/{len(rows)}] {symbol[:40]!r}', file=sys.stderr)
        if not repo.SYMBOL.fullmatch(symbol):
            report.append({'symbol': symbol[:40], 'status': 'skipped', 'why': 'not a usable symbol'})
            continue
        try:
            result = gather(symbol, name, tickers, names, inside)
        except Exception as error:  # noqa: BLE001  One bad filing must not stop the others.
            repo.draft_path(symbol).unlink(missing_ok=True)
            report.append({'symbol': symbol, 'status': 'error', 'why': f'{type(error).__name__}: {error}'[:300]})
            continue
        old, draft = repo.existing_fund(symbol), result['draft']
        if old:
            draft['name'] = old.get('name') or draft['name']
            result['existing'] = {'asOf': old.get('asOf'), 'has': [d for d, w in old['weights'].items() if w]}
            if draft.get('asOf') and old.get('asOf', '') > draft['asOf']:
                result['status'] = 'existing-is-newer'
        path = repo.draft_path(symbol)
        repo.save_text(path, json.dumps(result, indent=2, ensure_ascii=False))
        report.append({'symbol': symbol, 'status': result['status'], 'kind': result['kind'], 'name': draft['name'], 'asOf': draft.get('asOf'),
                       'covered': {d: round(sum(w.values()), 4) for d, w in draft['weights'].items() if w}, 'questions': result['questions'],
                       **({'evidence': result['evidence']} if result['kind'] == 'company' else {}),
                       **({'existing': result['existing']} if old else {}), 'draft': str(path)})

    asked = {part for r in report for q in r.get('questions', []) for part in q['field'].split(' and ')}
    keys = repo.allowed_keys()
    print(json.dumps({'allowedKeys': {d: keys[d] for d in keys if d in asked}, 'results': report}, indent=2, ensure_ascii=False))
    return 1 if any(r['status'] == 'error' for r in report) else 0


if __name__ == '__main__':
    sys.exit(main())
