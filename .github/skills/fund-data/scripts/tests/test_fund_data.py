#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyyaml==6.0.3"]
# ///
"""Offline tests: uv run .github/skills/fund-data/scripts/tests/test_fund_data.py"""
import io
import json
import os
import sys
import tempfile
import unittest
import urllib.error
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import gather
import issuer_files
import notes
import publish
import repo
from holdings import REGION_OF, REGIONS, CompanyNames, Position, clean_name, issuer_country, maturity_key, office_may_mislead, summarise
from sec_tickers import COMPANIES, FUNDS, Tickers

COMPANY_LIST = {'0': {'cik_str': 789019, 'ticker': 'MSFT', 'title': 'MICROSOFT CORP'}, '1': {'cik_str': 1067983, 'ticker': 'BRK-B', 'title': 'BERKSHIRE'}}
FUND_LIST = {'fields': ['cik', 'seriesId', 'classId', 'symbol'], 'data': [[36405, 'S000002839', 'C000092055', 'VOO']]}


class Answer(io.BytesIO):
    headers = {'Last-Modified': 'Wed, 23 Dec 2026 22:10:41 GMT'}


class TickerLists(unittest.TestCase):
    def setUp(self):
        self.enterContext(mock.patch.dict(os.environ, {'EDGAR_IDENTITY': 'Test test@example.com'}))
        self.folder = Path(self.enterContext(tempfile.TemporaryDirectory()))
        self.requests = []
        self.remote = {COMPANIES: COMPANY_LIST, FUNDS: FUND_LIST}
        Tickers(self.folder, self.open, smallest=1).refresh()
        self.requests.clear()
        self.tickers = Tickers(self.folder, self.open, smallest=1)

    def open(self, request, timeout):
        self.requests.append(request)
        name = request.full_url.rsplit('/', 1)[1]
        if self.remote[name] is None:
            raise urllib.error.HTTPError(request.full_url, 304, 'Not Modified', {}, None)
        return Answer(json.dumps(self.remote[name]).encode())

    def test_a_local_hit_never_downloads(self):
        self.assertEqual(self.tickers.lookup('brk.b').cik, 1067983)
        self.assertEqual(self.tickers.lookup('VOO').class_id, 'C000092055')
        self.assertEqual(self.requests, [])

    def test_a_miss_asks_once_and_only_for_what_changed(self):
        self.remote = {COMPANIES: None, FUNDS: {'data': [*FUND_LIST['data'], [1, 'S1', 'C1', 'NEWF']]}}
        self.assertEqual(self.tickers.lookup('NEWF').series_id, 'S1')
        self.assertIsNone(self.tickers.lookup('NOPE'))
        self.assertEqual(self.tickers.lookup('MSFT').cik, 789019)
        self.assertEqual(len(self.requests), 2)
        self.assertEqual(self.requests[0].get_header('If-modified-since'), Answer.headers['Last-Modified'])

    def test_being_offline_is_said_plainly(self):
        self.tickers.opener = mock.Mock(side_effect=urllib.error.URLError('no route'))
        with self.assertRaisesRegex(ConnectionError, 'could not be reached .* no route'):
            self.tickers.lookup('NOPE')

    def test_a_short_answer_keeps_the_old_copy(self):
        before = (self.folder / COMPANIES).read_bytes()
        self.remote[COMPANIES] = {}
        with self.assertRaises(ValueError):
            self.tickers.refresh()
        self.assertEqual((self.folder / COMPANIES).read_bytes(), before)


class Holdings(unittest.TestCase):
    def sum(self, *positions):
        return summarise(list(positions), repo.allowed_keys(), CompanyNames(['Alphabet', 'Tencent']))

    def test_regions_match_the_app(self):
        keys = repo.allowed_keys()
        self.assertLessEqual(set(REGIONS), set(keys['region']))
        self.assertLessEqual(set(REGION_OF), set(keys['country']))
        self.assertEqual(set(keys['country']) - set(REGION_OF), {'AR', 'VN'})

    def test_share_classes_are_one_company_and_cash_is_left_out(self):
        result = self.sum(
            Position('Alphabet Inc', 0.03, 'EC', 'CORP', 'US', 'USD', lei='L1'), Position('Alphabet Inc', 0.02, 'EC', 'CORP', 'US', 'USD', lei='L1'),
            Position('Tencent Holdings Limited', 0.1, 'EC', 'CORP', 'KY', 'HKD'), Position('Market Liquidity Fund', 0.2, 'STIV', 'RF', 'US', 'USD'))
        self.assertEqual(result['companies'], {'Tencent': 0.1, 'Alphabet': 0.05})
        self.assertEqual(result['weights']['country'], {'US': 0.05})
        self.assertEqual(result['unplaced'], {'KY': 0.1})

    def test_mortgage_bonds_count_as_government_but_have_no_maturity(self):
        result = self.sum(
            Position('US Treasury', 0.4, 'STIV', 'UST', 'US', 'USD', years=0.2), Position('Fannie Mae', 0.3, 'ABS-MBS', 'USGSE', 'US', 'USD', years=29),
            Position('Some Corp', 0.2, 'DBT', 'CORP', 'US', 'USD', years=3.0))
        self.assertEqual(result['weights']['creditQuality'], {'us-government': 0.7})
        self.assertEqual(result['weights']['maturity'], {'0-1': 0.4, '3-5': 0.2})
        self.assertEqual(result['companies'], {})

    def test_a_breakdown_above_the_whole_fund_is_left_out(self):
        result = self.sum(Position('A', 0.9, 'EC', 'CORP', 'US', 'USD'), Position('B', 0.5, 'EC', 'CORP', 'US', 'USD'))
        self.assertNotIn('country', result['weights'])
        self.assertEqual(result['over']['country'], 1.4)

    def test_a_share_traded_in_hong_kong_is_not_always_from_there(self):
        cases = {('HK', 'KYG875721634'): 'KY', ('HK', 'CNE1000002H1'): 'CN', ('HK', 'HK0000069689'): 'HK', ('HK', None): 'HK', ('TW', 'US8740391003'): 'TW'}
        for (reported, isin), country in cases.items():
            self.assertEqual(issuer_country(reported, isin), country)

    def test_an_office_that_says_little_about_the_company(self):
        for (country, currency), expected in {('HK', 'CNY'): True, ('IE', 'CNY'): True, ('HK', 'USD'): True, ('HK', 'HKD'): False, ('TW', 'TWD'): False,
                                              ('US', 'USD'): False, ('CA', 'USD'): False, ('NL', 'EUR'): False}.items():
            self.assertEqual(office_may_mislead(country, currency), expected, (country, currency))

    def test_a_table_of_the_issuer_replaces_the_countries_of_its_holdings(self):
        result = summarise([Position('Tencent', 0.3, 'EC', 'CORP', 'KY', 'HKD', placed=True), Position('Other', 0.2, 'EC', 'CORP', 'US', 'USD')],
                           repo.allowed_keys(), CompanyNames(), {'sector': {'energy': 0.3}, 'country': {'CN': 0.29, 'Atlantis': 0.01}})
        self.assertEqual(result['weights']['country'], {'CN': 0.29, 'US': 0.2})
        self.assertEqual(result['weights']['region'], {'emerging-asia': 0.29, 'us': 0.2})
        self.assertEqual((result['weights']['sector'], result['unplaced']), ({'energy': 0.3}, {'Atlantis': 0.01}))

    def test_maturity_limits(self):
        self.assertEqual([maturity_key(y) for y in (0.99, 1, 3, 5, 7, 10, 20)], ['0-1', '1-3', '3-5', '5-7', '7-10', '10-20', '20-plus'])

    def test_names(self):
        for name, clean in {'Meta Platforms Inc': 'Meta Platforms', 'Procter & Gamble Co/The': 'Procter & Gamble', 'Amazon.com Inc': 'Amazon',
                            'Novo Nordisk A/S': 'Novo Nordisk', 'Merck KGaA': 'Merck KGaA', 'Merck & Co Inc': 'Merck'}.items():
            self.assertEqual(clean_name(name), clean)


class IssuerFiles(unittest.TestCase):
    def test_ishares_holdings(self):
        text = '''Some ETF
Fund Holdings as of,"Aug 31, 2026"

Ticker,Name,Sector,Asset Class,Market Value,Weight (%),Location
"700","TENCENT","Communication","Equity","4.00","0.00","China"
"005930","SAMSUNG","Information Technology","Equity","6.00","0.00","Korea (South)"
"X","TREASURY NOTE","Treasury","Fixed Income","50.00","50.00","United States"
"USD","USD CASH","Cash and/or Derivatives","Cash","40.00","40.00","United States"
'''
        as_of, tables = issuer_files.parse_ishares(text)
        self.assertEqual(as_of, '2026-08-31')
        self.assertEqual(tables['sector'], {'communication-services': 0.04, 'information-technology': 0.06})
        self.assertEqual(tables['country'], {'CN': 0.04, 'KR': 0.06, 'US': 0.5})
        self.assertIsNone(issuer_files.parse_ishares(text.replace('Aug 31, 2026', '-')))

    def test_spdr_fact_sheet(self):
        text = '''ETF Trust\nSPY\n  As of 09/30/2026\nGross Expense Ratio (%) 0.0945\nSector weights Weight (%)\nInformation Technology 39.71\nFinancials 11.40
     Totals may not equal 100\nQuality Breakdown Weight (%)\nAaa 3.50\nBaa 11.47\n1\n'''
        as_of, tables, cost = issuer_files.parse_spdr(text, 'SPY')
        self.assertEqual((as_of, round(cost, 6)), ('2026-09-30', 0.000945))
        self.assertEqual({k: round(v, 4) for k, v in tables['sector'].items()}, {'information-technology': 0.3971, 'financials': 0.114})
        self.assertEqual(set(tables['creditQuality']), {'aaa', 'bbb'})
        self.assertIsNone(issuer_files.parse_spdr(text, 'SPYG'))
        # The sectors of bonds are not those of companies.
        self.assertNotIn('sector', issuer_files.parse_spdr(text.replace('Financials', 'Treasury'), 'SPY')[1])


class Gathering(unittest.TestCase):
    def result(self, kind, questions, office=None):
        return {'kind': kind, 'questions': dict.fromkeys(questions, 'why'), 'given': {}, 'evidence': {'office': office},
                'draft': {'asOf': '2026-09-30', 'weights': {}, 'data_source': ['https://www.sec.gov/new']}}

    def test_answers_with_the_same_date_are_kept(self):
        old = {'asOf': '2026-09-30', 'weights': {'sector': {'energy': 1.0}}, 'data_source': ['https://www.sec.gov/old', 'https://www.example.com/f.pdf']}
        result = self.result('fund', ['sector', 'creditQuality'])
        gather.carry_over(result, old)
        self.assertEqual(result['draft']['weights'], {'sector': {'energy': 1.0}})
        self.assertEqual(result['draft']['data_source'], ['https://www.sec.gov/new', 'https://www.example.com/f.pdf'])
        self.assertEqual((list(result['questions']), result['given']), (['creditQuality'], {'sector': 'example.com'}))
        older = self.result('fund', ['sector'])
        gather.carry_over(older, {**old, 'asOf': '2026-06-30'})
        self.assertIn('sector', older['questions'])

    def test_a_company_keeps_its_industry_but_not_its_old_office(self):
        old = {'asOf': '2025-01-01', 'weights': {'sector': {'energy': 1.0}, 'industry': {'oil-gas': 1.0}, 'country': {'HK': 1.0}, 'region': {'pacific-developed': 1.0}}}
        result = self.result('company', ['industry', 'country'], office='HK')
        gather.carry_over(result, old)
        self.assertEqual(list(result['questions']), ['country'])
        chosen = self.result('company', ['country'], office='HK')
        gather.carry_over(chosen, {**old, 'weights': {'country': {'CN': 1.0}, 'region': {'emerging-asia': 1.0}}})
        self.assertEqual(chosen['draft']['weights']['country'], {'CN': 1.0})

    def test_worksheets_stay_short_and_lose_nothing(self):
        self.enterContext(mock.patch.object(repo, 'WORK', Path(self.enterContext(tempfile.TemporaryDirectory()))))
        items = [{'symbol': f'S{i}', 'questions': {'industry': 'why'}, 'evidence': {'business': 'é' * 600}} for i in range(60)]
        files = [Path(f).read_text(encoding='utf-8') for f in gather.worksheets(items)]
        self.assertTrue(all(len(f.encode()) <= gather.WORKSHEET_SIZE for f in files))
        self.assertEqual([q['symbol'] for f in files for q in json.loads(f)['questions']], [i['symbol'] for i in items])
        self.assertIn('software', json.loads(files[0])['allowedKeys']['industry']['information-technology'])


class Publishing(unittest.TestCase):
    def gathered(self, kind='fund'):
        return {'kind': kind, 'questions': {}, 'given': {}, 'note': [notes.part('From N-PORT.'), notes.part('Countries are as reported there.', 'country')], 'draft': {
            'symbol': 'VOO', 'name': 'Fund: "A"', 'asOf': '2026-09-30', 'sourceUrl': 'https://www.sec.gov/a', 'fetchedOn': '2026-12-01',
            'data_source': ['https://www.sec.gov/a'], 'note': 'From N-PORT.', 'expenseRatio': 0.000945,
            'weights': {'country': {'NO': 0.6, 'US': 0.4}, 'maturity': {'0-1': 0.0001}}, 'companies': {'No': 0.1}}}

    def test_figures_need_a_source_and_a_date(self):
        sector = {'weights': {'sector': {'energy': 0.1}}}
        for answer in (sector, {**sector, 'data_source': ['https://example.com']}):
            with self.assertRaises(publish.Refused):
                publish.merge(self.gathered(), answer)

    def test_an_answer_replaces_a_breakdown_and_the_oldest_date_counts(self):
        fund = publish.merge(self.gathered(), {'asOf': '2026-08-31', 'data_source': ['https://example.com'], 'weights': {'country': {'US': 0.9}}})
        self.assertEqual(fund['weights']['country'], {'US': 0.9})
        self.assertEqual((fund['asOf'], fund['data_source']), ('2026-08-31', ['https://www.sec.gov/a', 'https://example.com']))

    def test_a_company_needs_only_a_key(self):
        fund = publish.merge(self.gathered('company'), {'weights': {'industry': 'software', 'country': 'CN'}})
        self.assertEqual(fund['weights']['sector'], {'information-technology': 1.0})
        self.assertEqual(fund['weights']['region'], {'emerging-asia': 1.0})
        self.assertIn('chosen from its description', fund['note'])

    def test_breakdowns_cannot_disagree(self):
        with self.assertRaisesRegex(publish.Refused, 'belongs to the sector information-technology'):
            publish.merge(self.gathered('company'), {'weights': {'sector': 'energy', 'industry': 'software'}})
        figures = {'asOf': '2026-09-30', 'data_source': ['https://example.com']}
        with self.assertRaisesRegex(publish.Refused, 'regions without countries'):
            publish.merge(self.gathered(), {**figures, 'weights': {'region': {'us': 0.9}}})
        fund = publish.merge(self.gathered(), {**figures, 'weights': {'country': {'CN': 0.3, 'IN': 0.2}}})
        self.assertEqual(fund['weights']['region'], {'emerging-asia': 0.5})

    def test_the_note_credits_the_right_source(self):
        self.assertEqual(publish.merge(self.gathered(), {})['note'], 'From N-PORT. Countries are as reported there.')
        answer = {'asOf': '2026-09-30', 'data_source': ['https://www.example.com/a.pdf'], 'weights': {'country': {'US': 0.9}}}
        self.assertEqual(publish.merge(self.gathered(), answer)['note'], 'From N-PORT. Region and country are from example.com.')

    def test_newer_or_fuller_files_are_kept(self):
        fund = publish.merge(self.gathered(), {})
        for old in ({'asOf': '2026-12-01', 'weights': {}}, {'asOf': '2026-01-01', 'weights': {'sector': {'energy': 1.0}}}):
            with self.assertRaises(publish.Refused):
                publish.guard(fund, old, allow_loss=False)

    def test_a_partial_breakdown_does_not_replace_a_published_one(self):
        gathered = {**self.gathered(), 'questions': {'country': 'Some is not placed.'}}
        old = {'asOf': '2026-01-01', 'weights': {'country': {'US': 1.0}}}
        with self.assertRaises(publish.Refused):
            publish.guard(publish.merge(gathered, {}), old, False, publish.still_open(gathered, {}))
        answer = {'asOf': '2026-09-30', 'data_source': ['https://example.com'], 'weights': {'country': {'US': 0.9}, 'region': {'us': 0.9}}}
        publish.guard(publish.merge(gathered, answer), old, False, publish.still_open(gathered, answer))

    def test_the_written_file_passes_the_app_check_and_reads_back(self):
        fund = {**self.gathered()['draft'], 'updated_date': '2026-12-01T10:00:00Z'}
        text = repo.to_yaml(fund)
        self.assertEqual(repo.problems('VOO', text, False), [])
        self.assertEqual(repo.parse_fund(text), fund)

    def test_the_app_check_refuses_an_unknown_key(self):
        fund = {**self.gathered()['draft'], 'updated_date': '2026-12-01T10:00:00Z', 'weights': {'sector': {'technology': 1.0}}}
        self.assertTrue(repo.problems('VOO', repo.to_yaml(fund), False))


if __name__ == '__main__':
    unittest.main()
