import type { Portfolio } from '../types';

/**
 * The portfolio a fresh install starts with (and "Replace with example"
 * restores): four ETFs aiming at 35% World, 25% World ex USA, 30% Emerging
 * Markets and 10% World Small Cap.
 *
 * Prices and exchange rates are a snapshot; Refresh prices brings them up to date.
 */
export const SAMPLE_PORTFOLIO: Portfolio = {
  version: 2,
  name: 'My portfolio',
  settings: {
    baseCurrency: 'CHF',
    cashBalances: { CHF: 290.4 },
    fxRates: { USD: 0.842886, EUR: 0.919287 },
    rounding: 'truncate',
    allowSell: true,
    feeMode: 'all',
    allowFractionalShares: false,
    useLeftoverCash: true,
    conversionSpread: 0.0025,
    conversionFee: 0,
    driftTolerance: 0.005,
  },
  positions: [
    {
      id: 'p_swda',
      ticker: 'SWDA',
      name: 'iShares Core MSCI World',
      isin: 'IE00B4L5Y983',
      currency: 'USD',
      unitPrice: 141.23,
      shares: 321.4,
      targetWeight: 0.35,
      fee: 65, // USD, the currency SWDA trades in
      quoteSymbol: 'SWDA.L',
    },
    {
      id: 'p_wxus',
      ticker: 'WXUS',
      name: 'UBS ETF MSCI World ex USA UCITS ETF USD A-acc',
      isin: 'LU2807512947',
      currency: 'USD',
      unitPrice: 16.666,
      shares: 1753,
      targetWeight: 0.25,
      fee: 65,
      quoteSymbol: 'WXUS.SW',
      exposureProfile: 'msci-world-ex-us',
    },
    {
      id: 'p_eimi',
      ticker: 'EIMI',
      name: 'iShares Core MSCI EM IMI',
      isin: 'IE00BKM4GZ66',
      currency: 'USD',
      unitPrice: 48.99,
      shares: 794,
      targetWeight: 0.3,
      fee: 20,
      quoteSymbol: 'EIMI.L',
    },
    {
      id: 'p_iusn',
      ticker: 'IUSN',
      name: 'iShares MSCI World Small Cap',
      isin: 'IE00BF4RFH31',
      currency: 'EUR',
      unitPrice: 9.254,
      shares: 1243,
      targetWeight: 0.1,
      fee: 38,
      quoteSymbol: 'IUSN.DE',
    },
  ],
};
