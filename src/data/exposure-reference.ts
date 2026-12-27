import type { ExposureDimension, ExposureProfile } from '@/core/types'

type Rows = [key: string, weight: number][]
const profile = (
  asOf: string, sourceUrl: string, expenseRatio: number, weights: Partial<Record<ExposureDimension, Rows>>, companies?: Rows,
): ExposureProfile => {
  const list = (rows: Rows) => rows.map(([key, weight]) => ({ key, weight }))
  return {
    source: 'reference', asOf, sourceUrl, expenseRatio,
    weights: Object.fromEntries(Object.entries(weights).map(([dimension, rows]) => [dimension, list(rows)])),
    ...(companies ? { companies: list(companies) } : {}),
  }
}

/**
 * Figures copied from the issuers' own documents, fetched on 2026-12-27. A dimension is left out when the document does not give it:
 * - iShares: the fund page and the holdings file it links to. Country and currency are holdings added up. Dollar-quoted receipts for
 *   foreign companies are left out of currency, because the quote currency is not theirs. AGG maturity uses the issuer's weighted average life.
 * - Vanguard: fact sheets, which list the ten largest countries (as a share of common stock) and the ten largest holdings.
 *   Where they use ICB sectors these are omitted, since ICB groups companies differently from the GICS-style keys here.
 * - State Street: the SPY fact sheet, which has no country table.
 * Region is the sum of the listed countries, so it is partial where the country list is. Share classes of one company are added together.
 */
export const REFERENCE: Record<string, ExposureProfile> = {
  IVV: profile('2026-12-24', 'https://www.ishares.com/us/products/239726/ishares-core-s-p-500-etf', 0.0003, {
    region: [
      ['us', 0.9985],
    ],
    country: [
      ['US', 0.9985],
    ],
    sector: [
      ['information-technology', 0.3518], ['financials', 0.1228], ['health-care', 0.1026], ['consumer-discretionary', 0.0974],
      ['communication-services', 0.096], ['industrials', 0.0838], ['consumer-staples', 0.0509], ['energy', 0.0359], ['utilities', 0.0214],
      ['real-estate', 0.0193], ['materials', 0.0167],
    ],
    currency: [
      ['USD', 0.9985],
    ],
  }, [
    ['Apple', 0.0783], ['Microsoft', 0.054], ['NVIDIA', 0.0533], ['Alphabet', 0.0485], ['Amazon', 0.0421], ['Broadcom', 0.0297],
    ['Meta Platforms', 0.0254], ['Tesla', 0.0173], ['Berkshire Hathaway', 0.0169], ['Eli Lilly', 0.0168],
  ]),
  VOO: profile('2026-09-30', 'https://fund-docs.vanguard.com/F0968.pdf', 0.0003, {
    sector: [
      ['information-technology', 0.397], ['financials', 0.114], ['communication-services', 0.099], ['health-care', 0.093],
      ['consumer-discretionary', 0.086], ['industrials', 0.08], ['consumer-staples', 0.044], ['energy', 0.034], ['utilities', 0.019],
      ['materials', 0.017], ['real-estate', 0.017],
    ],
  }, [
    ['NVIDIA', 0.084], ['Apple', 0.074], ['Microsoft', 0.058], ['Alphabet', 0.055], ['Amazon', 0.037], ['Broadcom', 0.025],
    ['Meta Platforms', 0.024], ['Micron Technology', 0.018], ['Tesla', 0.015], ['Advanced Micro Devices', 0.015],
  ]),
  SPY: profile('2026-09-30', 'https://www.ssga.com/library-content/products/factsheets/etfs/us/factsheet-us-en-spy.pdf', 0.000945, {
    sector: [
      ['information-technology', 0.3971], ['financials', 0.114], ['communication-services', 0.0995], ['health-care', 0.0926],
      ['consumer-discretionary', 0.086], ['industrials', 0.0805], ['consumer-staples', 0.0437], ['energy', 0.034], ['utilities', 0.0188],
      ['real-estate', 0.017], ['materials', 0.017],
    ],
  }, [
    ['NVIDIA', 0.0838], ['Apple', 0.0737], ['Microsoft', 0.0577], ['Alphabet', 0.0552], ['Amazon', 0.0371], ['Broadcom', 0.0253],
    ['Meta Platforms', 0.0242], ['Micron Technology', 0.0182], ['Tesla', 0.0152],
  ]),
  ITOT: profile('2026-12-24', 'https://www.ishares.com/us/products/239724/ishares-core-s-p-total-u-s-stock-market-etf', 0.0003, {
    region: [
      ['us', 0.9979], ['canada', 0.0002], ['pacific-developed', 0.0002], ['europe-developed', 0.0001],
    ],
    country: [
      ['US', 0.9979], ['CA', 0.0002], ['AU', 0.0002], ['SE', 0.0001],
    ],
    sector: [
      ['information-technology', 0.3326], ['financials', 0.1239], ['health-care', 0.1077], ['communication-services', 0.0966],
      ['consumer-discretionary', 0.0957], ['industrials', 0.0942], ['consumer-staples', 0.048], ['energy', 0.0361], ['real-estate', 0.0231],
      ['utilities', 0.021], ['materials', 0.0194],
    ],
    currency: [
      ['USD', 0.9979],
    ],
  }, [
    ['Apple', 0.0695], ['Microsoft', 0.0479], ['NVIDIA', 0.0472], ['Alphabet', 0.043], ['Amazon', 0.0373], ['Broadcom', 0.0263],
    ['Meta Platforms', 0.0225], ['Tesla', 0.0153], ['Berkshire Hathaway', 0.015], ['Eli Lilly', 0.0149],
  ]),
  VTI: profile('2026-09-30', 'https://fund-docs.vanguard.com/F0970.pdf', 0.0003, {
  }, [
    ['NVIDIA', 0.071], ['Apple', 0.066], ['Microsoft', 0.052], ['Alphabet', 0.049], ['Amazon', 0.033], ['Broadcom', 0.023],
    ['Meta Platforms', 0.022], ['Micron Technology', 0.016], ['Tesla', 0.014], ['Advanced Micro Devices', 0.014],
  ]),
  IXUS: profile('2026-12-24', 'https://www.ishares.com/us/products/244048/ishares-core-msci-total-international-stock-etf', 0.0007, {
    region: [
      ['europe-developed', 0.2883], ['emerging-asia', 0.249], ['japan', 0.1557], ['uk', 0.0879], ['canada', 0.0866], ['pacific-developed', 0.065],
      ['emerging-emea', 0.0354], ['emerging-americas', 0.0204], ['middle-east-developed', 0.0098],
    ],
    country: [
      ['JP', 0.1557], ['GB', 0.0879], ['CA', 0.0866], ['TW', 0.0776], ['CN', 0.0594], ['KR', 0.0556], ['CH', 0.0554], ['FR', 0.0543], ['DE', 0.0491],
      ['IN', 0.0469], ['AU', 0.0429], ['NL', 0.0288], ['SE', 0.0232], ['ES', 0.0214], ['IT', 0.0189], ['BR', 0.0118], ['DK', 0.0108], ['HK', 0.0108],
      ['SG', 0.01], ['ZA', 0.0099], ['IL', 0.0098], ['BE', 0.0079], ['SA', 0.0079], ['FI', 0.0066], ['NO', 0.0058], ['MX', 0.0055], ['AE', 0.005],
      ['PL', 0.0038], ['TH', 0.0036], ['MY', 0.0034], ['AT', 0.0025], ['IE', 0.0023], ['KW', 0.002], ['GR', 0.002], ['QA', 0.0018], ['ID', 0.0016],
      ['CL', 0.0015], ['TR', 0.0014], ['NZ', 0.0013], ['PT', 0.0013], ['HU', 0.001], ['PE', 0.001], ['PH', 0.0009], ['CO', 0.0006], ['CZ', 0.0004],
      ['EG', 0.0002],
    ],
    sector: [
      ['financials', 0.2335], ['information-technology', 0.174], ['industrials', 0.1515], ['consumer-discretionary', 0.0833],
      ['health-care', 0.0787], ['materials', 0.0721], ['consumer-staples', 0.055], ['energy', 0.0495], ['communication-services', 0.0444],
      ['utilities', 0.0335], ['real-estate', 0.0227],
    ],
    currency: [
      ['EUR', 0.1936], ['JPY', 0.1557], ['CAD', 0.0866], ['GBP', 0.0856], ['TWD', 0.0776], ['HKD', 0.0578], ['KRW', 0.0556], ['CHF', 0.0554],
      ['INR', 0.0469], ['AUD', 0.0429], ['SEK', 0.0208], ['DKK', 0.0108], ['BRL', 0.0102], ['ZAR', 0.0099], ['CNY', 0.0095], ['SGD', 0.0089],
      ['SAR', 0.0079], ['ILS', 0.0075], ['NOK', 0.0058], ['MXN', 0.0055], ['AED', 0.005], ['PLN', 0.0038], ['THB', 0.0036], ['MYR', 0.0034],
      ['KWD', 0.002], ['QAR', 0.0018], ['IDR', 0.0016], ['CLP', 0.0015], ['TRY', 0.0014], ['NZD', 0.0013], ['HUF', 0.001], ['PHP', 0.0009],
      ['COP', 0.0006], ['CZK', 0.0004], ['EGP', 0.0002],
    ],
  }, [
    ['Taiwan Semiconductor Manufacturing', 0.04], ['Samsung Electronics', 0.0187], ['ASML', 0.0134], ['SK hynix', 0.0127], ['Roche', 0.0088],
    ['Tencent', 0.0071], ['Shell', 0.0071], ['Novartis', 0.007], ['AstraZeneca', 0.0068], ['HSBC', 0.0068],
  ]),
  VXUS: profile('2026-09-30', 'https://fund-docs.vanguard.com/F3369.pdf', 0.0005, {
    region: [
      ['emerging-asia', 0.272], ['japan', 0.161], ['europe-developed', 0.142], ['uk', 0.081], ['canada', 0.079],
    ],
    country: [
      ['JP', 0.161], ['TW', 0.093], ['GB', 0.081], ['CA', 0.079], ['CN', 0.069], ['KR', 0.067], ['CH', 0.048], ['FR', 0.048], ['DE', 0.046],
      ['IN', 0.043],
    ],
  }, [
    ['Taiwan Semiconductor Manufacturing', 0.043], ['Samsung Electronics', 0.023], ['SK hynix', 0.017], ['ASML', 0.016], ['Tencent', 0.008],
    ['HSBC', 0.008], ['Roche', 0.007], ['Shell', 0.006], ['Royal Bank of Canada', 0.006], ['Novartis', 0.006],
  ]),
  IEFA: profile('2026-12-24', 'https://www.ishares.com/us/products/244049/ishares-core-msci-eafe-etf', 0.0008, {
    region: [
      ['europe-developed', 0.4722], ['japan', 0.256], ['uk', 0.1444], ['pacific-developed', 0.1068], ['middle-east-developed', 0.0161],
      ['emerging-emea', 0.0002],
    ],
    country: [
      ['JP', 0.256], ['GB', 0.1444], ['CH', 0.0908], ['FR', 0.0886], ['DE', 0.0805], ['AU', 0.0701], ['NL', 0.047], ['SE', 0.0379], ['ES', 0.0351],
      ['IT', 0.0314], ['HK', 0.0181], ['DK', 0.0176], ['SG', 0.0165], ['IL', 0.0161], ['BE', 0.0129], ['FI', 0.0109], ['NO', 0.0094], ['AT', 0.0041],
      ['IE', 0.0038], ['PT', 0.0022], ['NZ', 0.0021], ['GR', 0.0002],
    ],
    sector: [
      ['financials', 0.2317], ['industrials', 0.196], ['health-care', 0.1081], ['information-technology', 0.093], ['consumer-discretionary', 0.0876],
      ['consumer-staples', 0.069], ['materials', 0.064], ['communication-services', 0.0412], ['energy', 0.0394], ['utilities', 0.038],
      ['real-estate', 0.0278],
    ],
    currency: [
      ['EUR', 0.314], ['JPY', 0.256], ['GBP', 0.1407], ['CHF', 0.0908], ['AUD', 0.0701], ['SEK', 0.034], ['DKK', 0.0176], ['HKD', 0.017],
      ['SGD', 0.0148], ['ILS', 0.0126], ['NOK', 0.0095], ['NZD', 0.0021],
    ],
  }, [
    ['ASML', 0.022], ['Roche', 0.0145], ['Shell', 0.0117], ['Novartis', 0.0115], ['AstraZeneca', 0.0112], ['HSBC', 0.0111], ['Nestlé', 0.0108],
    ['Toyota Motor', 0.0086], ['Siemens', 0.0085], ['Mitsubishi UFJ Financial Group', 0.0084],
  ]),
  VEA: profile('2026-09-30', 'https://fund-docs.vanguard.com/F0936.pdf', 0.0003, {
    region: [
      ['europe-developed', 0.263], ['japan', 0.219], ['uk', 0.111], ['canada', 0.108], ['emerging-asia', 0.092], ['pacific-developed', 0.056],
    ],
    country: [
      ['JP', 0.219], ['GB', 0.111], ['CA', 0.108], ['KR', 0.092], ['CH', 0.066], ['FR', 0.066], ['DE', 0.062], ['AU', 0.056], ['NL', 0.04],
      ['ES', 0.029],
    ],
  }, [
    ['Samsung Electronics', 0.032], ['SK hynix', 0.023], ['ASML', 0.022], ['HSBC', 0.011], ['Roche', 0.009], ['Shell', 0.009],
    ['Royal Bank of Canada', 0.009], ['Novartis', 0.008], ['Mitsubishi UFJ Financial Group', 0.008], ['AstraZeneca', 0.008],
  ]),
  IEMG: profile('2026-12-24', 'https://www.ishares.com/us/products/244050/ishares-core-msci-emerging-markets-etf', 0.0009, {
    region: [
      ['emerging-asia', 0.8145], ['emerging-emea', 0.1163], ['emerging-americas', 0.0666],
    ],
    country: [
      ['TW', 0.2543], ['CN', 0.1949], ['KR', 0.1809], ['IN', 0.1525], ['BR', 0.0382], ['ZA', 0.0328], ['SA', 0.0259], ['MX', 0.0178], ['AE', 0.0161],
      ['PL', 0.0128], ['TH', 0.0119], ['MY', 0.0114], ['KW', 0.0065], ['GR', 0.0063], ['QA', 0.0061], ['ID', 0.0052], ['CL', 0.0051], ['TR', 0.0046],
      ['PE', 0.0035], ['PH', 0.0034], ['HU', 0.0032], ['CO', 0.002], ['CZ', 0.0011], ['EG', 0.0009],
    ],
    sector: [
      ['information-technology', 0.3577], ['financials', 0.2048], ['consumer-discretionary', 0.0876], ['industrials', 0.0777], ['materials', 0.0614],
      ['communication-services', 0.0595], ['health-care', 0.0411], ['energy', 0.0354], ['consumer-staples', 0.0333], ['utilities', 0.0218],
      ['real-estate', 0.017],
    ],
    currency: [
      ['TWD', 0.2543], ['KRW', 0.1809], ['HKD', 0.1568], ['INR', 0.1525], ['BRL', 0.033], ['ZAR', 0.0328], ['CNY', 0.0312], ['SAR', 0.0259],
      ['MXN', 0.0178], ['AED', 0.0161], ['PLN', 0.0128], ['THB', 0.0119], ['MYR', 0.0114], ['KWD', 0.0065], ['EUR', 0.0063], ['QAR', 0.0061],
      ['IDR', 0.0052], ['CLP', 0.0051], ['TRY', 0.0046], ['PHP', 0.0034], ['HUF', 0.0032], ['COP', 0.002], ['CZK', 0.0011], ['EGP', 0.0009],
    ],
  }, [
    ['Taiwan Semiconductor Manufacturing', 0.1309], ['Samsung Electronics', 0.0611], ['SK hynix', 0.0414], ['Tencent', 0.0233], ['Alibaba', 0.0154],
    ['MediaTek', 0.0127], ['China Construction Bank', 0.0095], ['HDFC Bank', 0.0087], ['ICICI Bank', 0.0077], ['Hon Hai Precision Industry', 0.0069],
  ]),
  VWO: profile('2026-09-30', 'https://fund-docs.vanguard.com/F0964.pdf', 0.0006, {
    region: [
      ['emerging-asia', 0.805], ['emerging-emea', 0.082], ['emerging-americas', 0.064],
    ],
    country: [
      ['TW', 0.351], ['CN', 0.26], ['IN', 0.16], ['BR', 0.045], ['ZA', 0.036], ['SA', 0.03], ['MX', 0.019], ['MY', 0.017], ['TH', 0.017],
      ['AE', 0.016],
    ],
  }, [
    ['Taiwan Semiconductor Manufacturing', 0.164], ['Tencent', 0.029], ['Alibaba', 0.022], ['MediaTek', 0.019], ['Delta Electronics', 0.01],
    ['China Construction Bank', 0.01], ['Hon Hai Precision Industry', 0.008], ['ICBC', 0.007], ['HDFC Bank', 0.007], ['Reliance Industries', 0.007],
  ]),
  VT: profile('2026-09-30', 'https://fund-docs.vanguard.com/F3141.pdf', 0.0006, {
    region: [
      ['us', 0.624], ['emerging-asia', 0.086], ['japan', 0.06], ['europe-developed', 0.053], ['uk', 0.031], ['canada', 0.03],
    ],
    country: [
      ['US', 0.624], ['JP', 0.06], ['TW', 0.035], ['GB', 0.031], ['CA', 0.03], ['CN', 0.026], ['KR', 0.025], ['CH', 0.018], ['FR', 0.018],
      ['DE', 0.017],
    ],
  }, [
    ['NVIDIA', 0.046], ['Apple', 0.041], ['Microsoft', 0.033], ['Alphabet', 0.031], ['Amazon', 0.021], ['Taiwan Semiconductor Manufacturing', 0.016],
    ['Broadcom', 0.014], ['Meta Platforms', 0.014], ['Micron Technology', 0.01], ['Tesla', 0.009],
  ]),
  AGG: profile('2026-12-24', 'https://www.ishares.com/us/products/239458/ishares-core-u-s-aggregate-bond-etf', 0.0003, {
    region: [
      ['us', 0.9336], ['canada', 0.0101], ['uk', 0.01], ['europe-developed', 0.0092], ['emerging-americas', 0.0061], ['japan', 0.0054],
      ['emerging-asia', 0.0044], ['pacific-developed', 0.0023], ['emerging-emea', 0.0009], ['middle-east-developed', 0.0008],
    ],
    country: [
      ['US', 0.9336], ['CA', 0.0101], ['GB', 0.01], ['JP', 0.0054], ['MX', 0.0037], ['DE', 0.0022], ['AU', 0.0021], ['ES', 0.0015], ['PH', 0.0014],
      ['IE', 0.0013], ['BE', 0.0012], ['ID', 0.0011], ['NL', 0.0011], ['KR', 0.001], ['CL', 0.0009], ['PL', 0.0008], ['IL', 0.0008], ['PE', 0.0008],
      ['FR', 0.0007], ['CN', 0.0007], ['BR', 0.0007], ['CH', 0.0005], ['NO', 0.0003], ['IT', 0.0002], ['TW', 0.0002], ['LU', 0.0002], ['HU', 0.0001],
      ['AT', 0.0001], ['SE', 0.0001], ['HK', 0.0001], ['SG', 0.0001],
    ],
    currency: [
      ['USD', 0.994],
    ],
    creditQuality: [
      ['aaa', 0.0233], ['aa', 0.7366], ['a', 0.1191], ['bbb', 0.115],
    ],
    maturity: [
      ['0-1', 0.0055], ['1-3', 0.2225], ['3-5', 0.1875], ['5-7', 0.1264], ['7-10', 0.2627], ['10-20', 0.0913], ['20-plus', 0.0982],
    ],
  }),
  BND: profile('2026-09-30', 'https://fund-docs.vanguard.com/F0928.pdf', 0.0003, {
    creditQuality: [
      ['us-government', 0.69], ['aaa', 0.031], ['aa', 0.036], ['a', 0.12], ['bbb', 0.122],
    ],
  }),
}
