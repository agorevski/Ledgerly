#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["edgartools==6.8.0", "pypdf==7.4.2"]
# ///
"""Collect what the SEC, iShares and State Street publish about funds and companies, and list what is still open.

    uv run gather.py VOO MSFT BRK.B
    uv run gather.py --request data/exposure-request-20261228.json
    uv run gather.py VFIFX --inside "Name of a held fund=TICKER"
    uv run gather.py PLAN.CODE --like VFIFX --why "It has the same manager and index."

Nothing is written to the repository. Each draft goes to a cache folder, for publish.py. The open questions go to worksheets
there, each short enough to read at once. Standard output has a summary in JSON.
"""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import date
from pathlib import Path
from typing import TYPE_CHECKING

import repo
import table
from holdings import CompanyNames, office_may_mislead, regions_of, summarise
from model import Draft, Gathered, Part
from notes import CHOSEN, origin, part
from sec_tickers import Tickers

if TYPE_CHECKING:
    from sec_filings import CompanyData, FundData

# The cost, and the document it is from.
Cost = tuple[float, str]

# Smaller gaps than this are not worth a question.
WORTH_ASKING = 0.02
WORKSHEET_SIZE = 14_000


def percent(share: float) -> str:
    return f'{share * 100:.1f}%'


def ask(questions: dict[str, str], field: str, why: str) -> None:
    questions[field] = f'{questions[field]} {why}' if field in questions else why


def credit_quality(data: FundData, weights: dict, kinds: dict[str, float], given: dict[str, str], questions: dict[str, str]) -> None:
    """Ratings from the issuer's own tables, because N-PORT has none."""
    not_government = kinds.get('bonds', 0) - weights.get('creditQuality', {}).get('us-government', 0)
    if not_government <= WORTH_ASKING:
        return
    own = data.own_tables
    if own and not data.looked_inside and (ratings := own.tables.get('creditQuality')):
        weights['creditQuality'] = {k: round(ratings[k], 6) for k in repo.allowed_keys()['creditQuality'] if ratings.get(k)}
        given['creditQuality'] = origin(own.sources)
    else:
        ask(questions, 'creditQuality', f'N-PORT has no ratings. {percent(not_government)} of the fund is in bonds not backed by the US government.')


def fund_cost(cost: Cost | None, data: FundData, given: dict[str, str], questions: dict[str, str]) -> Cost | None:
    """The cost from the prospectus data, or else from the issuer's fact sheet."""
    own = data.own_tables
    if cost is None and own and own.cost is not None:
        cost, given['expenseRatio'] = (own.cost, own.sources[0]), origin(own.sources)
    if cost is None:
        ask(questions, 'expenseRatio', 'No cost was found for this share class in the prospectus data.')
    return cost


def issuer_tables(data: FundData, weights: dict, given: dict[str, str]) -> bool:
    """Credits the issuer's sectors and countries. True when they cover only some of the holdings, and so are mixed with N-PORT's."""
    by_issuer = [d for d in ('sector', 'country') if data.issuer[d]]
    # Mixed when some of the holdings belong to funds whose issuer has no such table.
    mixed = any(not p.placed and not p.is_cash for p in data.positions) and 'country' in by_issuer
    for dimension in by_issuer if not mixed else []:
        given |= {d: origin(data.issuer_sources) for d in ((dimension, 'region') if dimension == 'country' else (dimension,)) if d in weights}
    return mixed


def gaps(data: FundData, summary: dict, questions: dict[str, str]) -> None:
    """Questions about what the holdings leave out."""
    weights, kinds, unplaced = summary['weights'], summary['kinds'], summary['unplaced']
    if (shares := kinds.get('shares', 0) - sum(weights.get('sector', {}).values())) > WORTH_ASKING:
        ask(questions, 'sector', f'N-PORT has no sectors. {percent(shares)} of the fund is in shares without one.')
    if (missing := sum(unplaced.values())) > WORTH_ASKING:
        largest = ', '.join(f'{code} {percent(share)}' for code, share in list(unplaced.items())[:4])
        ask(questions, 'country', f'{percent(missing)} is registered where Ledgerly has no country ({largest}). A country and region table from the issuer is better.')
    invested = sum(kinds.get(k, 0) for k in ('shares', 'bonds', 'other'))
    if data.hedged and invested - sum(weights.get('currency', {}).values()) > WORTH_ASKING:
        ask(questions, 'currency', f"{', '.join(data.hedged[:3])} hedges its currencies, so the currency of its holdings is not the exposure and was left out.")
    for dimension in summary['over']:
        ask(questions, 'country' if dimension == 'region' else dimension, f'The {dimension} rows add up to more than 100%, so they were left out.')
    if (unmatched := sum(f['weight'] for f in data.unmatched)) > WORTH_ASKING:
        ask(questions, 'inside', f'Held funds worth {percent(unmatched)} could not be matched: {", ".join(f["name"] for f in data.unmatched[:4])}. If you know a ticker, '
            'run again with --inside "name=TICKER".')


def fund_note(data: FundData, weights: dict, kinds: dict[str, float], mixed: bool) -> list[Part]:
    inside = list(dict.fromkeys(data.looked_inside))
    return [
        part(f"Calculated from its SEC holdings report (N-PORT) and those of {len(inside)} fund{'s' * (len(inside) > 1)} it holds." if inside
             else 'Added up from the holdings in its SEC report (N-PORT).'),
        *([part(f'Some sectors and countries are from {origin(data.issuer_sources)}.', 'sector', 'country')] if mixed else []),
        *([part(f'Derivatives worth about {percent(data.derivatives)} of the fund are not counted.')] if data.derivatives > 0.05 else []),
        *([part(f"The funds are {', '.join(inside)}.")] if inside else []),
        *([part('Maturities leave out mortgage and asset-backed bonds.', 'maturity')] if weights.get('maturity') and kinds.get('assetBacked') else []),
        *([part('Countries are as reported there, usually where the issuer is registered.', 'country')] if weights.get('country') else [])]


def fund_draft(symbol: str, data: FundData, cost: Cost | None, names: CompanyNames) -> Gathered:
    summary = summarise(data.positions, repo.allowed_keys(), names, data.issuer)
    weights, kinds = summary['weights'], summary['kinds']
    given: dict[str, str] = {}
    questions: dict[str, str] = {}
    credit_quality(data, weights, kinds, given, questions)
    cost = fund_cost(cost, data, given, questions)
    own_sources = data.own_tables.sources if data.own_tables and 'creditQuality' in given else []
    sources = list(dict.fromkeys([*data.sources, *data.issuer_sources, *([cost[1]] if cost else []), *own_sources]))
    mixed = issuer_tables(data, weights, given)
    gaps(data, summary, questions)
    draft: Draft = {'symbol': symbol, 'name': data.name, 'asOf': data.as_of, 'sourceUrl': data.sources[0], 'fetchedOn': date.today().isoformat(),
                    'data_source': sources, 'basis': 'calculated' if data.looked_inside else None, 'expenseRatio': cost[0] if cost else None,
                    'weights': weights, 'companies': summary['companies']}
    return {'kind': 'fund', 'status': 'draft', 'draft': draft, 'note': fund_note(data, weights, kinds, mixed), 'given': given, 'questions': questions,
            'evidence': {'mix': kinds, 'derivatives': round(data.derivatives, 4), 'unplaced': summary['unplaced'], 'unmatched': data.unmatched}}


def company_draft(symbol: str, data: CompanyData, names: CompanyNames) -> Gathered:
    keys, questions, weights = repo.allowed_keys(), {}, {}
    note = [part(f'One company. Figures are from its {data.form} for the period ending {data.as_of}.')]
    if data.country not in keys['country']:
        questions['country'] = f'The head office on the cover page is {data.country or "not clear"}.'
    elif office_may_mislead(data.country, data.currency):
        questions['country'] = (f'The head office is in {data.country}, but it reports in {data.currency or "an unknown currency"}. '
                                'Choose the country where most of the business is, which is how MSCI places such companies.')
    else:
        weights['country'], weights['region'] = {data.country: 1.0}, regions_of({data.country: 1.0})
        note.append(part('Country is its head office.', 'country'))
    if data.currency in keys['currency']:
        weights['currency'] = {data.currency: 1.0}
        note.append(part('Currency is the one it reports in.', 'currency'))
    questions['industry'] = 'The SEC does not use GICS. Choose one key from the business. The sector follows from it.'
    draft: Draft = {'symbol': symbol, 'name': data.name, 'asOf': data.as_of, 'sourceUrl': data.source, 'fetchedOn': date.today().isoformat(),
             'data_source': [data.source], 'weights': weights, 'companies': {names(data.name): 1.0}}
    return {'kind': 'company', 'status': 'draft', 'draft': draft, 'note': note, 'given': {}, 'questions': questions,
            'evidence': {'office': data.country, 'industryCode': data.industry_code, 'category': data.category, 'business': data.business}}


def needs_source(symbol: str, name: str, why: str) -> Gathered:
    return {'kind': 'unknown', 'status': 'needs-source', 'questions': {'everything': why}, 'note': [], 'given': {}, 'evidence': {},
            'draft': {'symbol': symbol, 'name': name, 'fetchedOn': date.today().isoformat(), 'data_source': [], 'weights': {}}}


def carry_over(result: Gathered, old: dict) -> None:
    """Keeps answers of the existing row that are still true, so that nobody has to look them up again."""
    draft, questions, weights = result['draft'], result['questions'], old['weights']
    if old.get('basis') == 'similar-fund' and draft.get('basis') != 'similar-fund':
        return
    if result['kind'] == 'company':
        # What a company does and where it belongs does not age like a figure.
        kept = ['sector', 'industry'] if weights.get('industry') and 'industry' in questions else []
        if 'country' in questions and weights.get('country') and result['evidence']['office'] not in weights['country']:
            kept += ['country', 'region']
    elif old.get('asOf') == draft.get('asOf'):
        kept = [d for d in ('sector', 'creditQuality', 'currency', 'country') if d in questions and weights.get(d)]
        kept += ['region'] if 'country' in kept else []
        if 'expenseRatio' in questions and old.get('expenseRatio') is not None:
            kept.append('expenseRatio')
    else:
        kept = []
    kept = [d for d in kept if d == 'expenseRatio' or weights.get(d)]
    if not kept:
        return
    # The filings of the old row are not where these came from.
    sources = [s for s in old.get('data_source', []) if 'sec.gov/' not in s]
    for field in kept:
        if field == 'expenseRatio':
            draft['expenseRatio'] = old['expenseRatio']
        else:
            draft['weights'][field] = weights[field]
        questions.pop(field, None)
        result['given'][field] = origin(sources) if sources else CHOSEN if result['kind'] == 'company' else 'an earlier version of this row'
    draft['data_source'] = list(dict.fromkeys([*draft['data_source'], *sources]))
    result['kept'] = kept


def gather(symbol: str, name: str, listed: bool, tickers: Tickers, names: CompanyNames, args: argparse.Namespace) -> Gathered:
    if args.like:
        return similar_fund(symbol, name, tickers, names, args)
    # A workplace plan's code is not a ticker, so it is not worth asking the SEC for a newer list.
    sec = tickers.lookup(symbol) if listed else tickers.local(symbol)
    if sec is None:
        return needs_source(symbol, name, 'Not in the SEC ticker lists. Use the fund manager\'s own documents, or --like when a similar fund is public.')
    import sec_filings as filings
    if fund := filings.read_fund(sec, tickers, args.inside):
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


def similar_fund(symbol: str, name: str, tickers: Tickers, names: CompanyNames, args: argparse.Namespace) -> Gathered:
    """The figures of a public fund, for one that publishes nothing itself."""
    import sec_filings as filings
    sec = tickers.lookup(args.like)
    fund = filings.read_fund(sec, tickers, args.inside) if sec else None
    if fund is None:
        raise ValueError(f'{args.like} is not a fund with a holdings report')
    result = fund_draft(symbol, fund, None, names)
    draft = result['draft']
    result['note'].insert(0, part(f'Uses {fund.name} ({args.like}). {args.why}'))
    # Another fund has another cost, so it is never copied.
    draft |= {'name': name or symbol, 'basis': 'similar-fund', 'expenseRatio': None}
    if result['given'].pop('expenseRatio', None):
        draft['data_source'] = [*fund.sources, *fund.issuer_sources, *(fund.own_tables.sources if fund.own_tables and 'creditQuality' in result['given'] else [])]
        draft['data_source'] = list(dict.fromkeys(draft['data_source']))
    result['questions'].pop('expenseRatio', None)
    return result


def requested(args: argparse.Namespace) -> list[tuple[str, str]]:
    rows = [(s, '') for s in args.symbols]
    if args.request:
        rows += [(str(f.get('symbol', '')), str(f.get('name', ''))) for f in json.loads(args.request.read_text(encoding='utf-8'))['funds']]
    return list({symbol.strip().upper(): name for symbol, name in rows}.items())


def worksheets(results: list[dict]) -> list[str]:
    """Writes the questions, in files that a reader can open in one go."""
    folder, stamp = repo.WORK / 'worksheets', time.strftime('%Y%m%d-%H%M%S')
    for old in folder.glob('*.json') if folder.exists() else []:
        if time.time() - old.stat().st_mtime > 7 * 86_400:
            old.unlink()
    keys, files, page = repo.allowed_keys(), [], []

    def text_of(items: list[dict]) -> str:
        asked = {field for item in items for field in item['questions']}
        allowed = {d: repo.industries() if d == 'industry' else keys[d] for d in keys if d in asked}
        lines = [f'{json.dumps(d)}: {json.dumps(k)}' for d, k in allowed.items()]
        return ('{"allowedKeys": {\n' + ',\n'.join(lines) + '\n},\n"questions": [\n'
                + ',\n'.join(json.dumps(item, indent=1, ensure_ascii=False) for item in items) + '\n]}\n')

    def flush() -> None:
        path = folder / f'{stamp}-{len(files) + 1}.json'
        repo.save_text(path, text_of(page))
        files.append(str(path))

    for item in results:
        if page and len(text_of([*page, item]).encode()) > WORKSHEET_SIZE:
            flush()
            page = []
        page.append(item)
    if page:
        flush()
    return files


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument('symbols', nargs='*')
    parser.add_argument('--request', type=Path, help='a data/exposure-request-<time>.json file')
    parser.add_argument('--inside', action='append', default=[], metavar='NAME=TICKER', help='the ticker of a held fund that was not matched')
    parser.add_argument('--like', metavar='TICKER', help='use the figures of this public fund for one symbol that publishes nothing')
    parser.add_argument('--why', help='with --like: one sentence that says why that fund fits')
    args = parser.parse_args()
    rows = requested(args)
    if not rows:
        parser.error('name some symbols or a --request file')
    if bool(args.like) != bool(args.why) or (args.like and len(rows) != 1):
        parser.error('--like needs --why and exactly one symbol')
    if any('=' not in pair for pair in args.inside):
        parser.error('--inside needs NAME=TICKER')
    args.inside = dict(pair.rsplit('=', 1) for pair in args.inside)
    entries = table.read()
    tickers, names, listed = Tickers(), CompanyNames(table.known_companies(entries)), repo.listed([s for s, _ in rows if repo.SYMBOL.fullmatch(s)])
    summary: dict = {'complete': [], 'open': [], 'needs-source': [], 'existing-is-newer': [], 'failed': {}}
    asked = []

    for number, (symbol, name) in enumerate(rows, 1):
        print(f'[{number}/{len(rows)}] {symbol[:40]!r}', file=sys.stderr)
        if not repo.SYMBOL.fullmatch(symbol):
            summary['failed'][symbol[:40]] = 'not a usable symbol'
            continue
        old = table.existing_fund(symbol, entries)
        repo.stock_pace()
        try:
            result = gather(symbol, (old or {}).get('name') or name, symbol in listed, tickers, names, args)
        except Exception as error:  # noqa: BLE001  One bad filing must not stop the others.
            repo.draft_path(symbol).unlink(missing_ok=True)
            summary['failed'][symbol] = f'{type(error).__name__}: {error}'[:300]
            continue
        draft = result['draft']
        if old:
            draft['name'] = old.get('name') or draft['name']
            carry_over(result, old)
            if draft.get('asOf') and old.get('asOf', '') > draft['asOf']:
                result['status'] = 'existing-is-newer'
        repo.save_text(repo.draft_path(symbol), json.dumps(result, indent=2, ensure_ascii=False))
        status = result['status'] if result['status'] != 'draft' else 'open' if result['questions'] else 'complete'
        summary[status].append(symbol)
        if status in ('open', 'needs-source'):
            evidence = result['evidence'] if result['kind'] == 'company' else {}
            asked.append({'symbol': symbol, 'name': draft['name'], **({'asOf': draft['asOf']} if draft.get('asOf') else {}), 'questions': result['questions'],
                          **({'covered': {d: round(sum(w.values()), 3) for d, w in draft['weights'].items() if w}} if result['kind'] == 'fund' else {}),
                          **({'evidence': evidence} if evidence else {})})

    summary = {k: v for k, v in summary.items() if v} | {'worksheets': worksheets(asked), 'drafts': str(repo.draft_path('X').parent)}
    print(json.dumps(summary, ensure_ascii=False, indent=1) if len(rows) < 20 else json.dumps(summary, ensure_ascii=False))
    return 1 if summary.get('failed') else 0


if __name__ == '__main__':
    with repo.sec_slot():
        sys.exit(main())
