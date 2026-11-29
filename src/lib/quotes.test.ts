import { describe, expect, it } from 'vitest';
import { currencyMismatch, fetchFxRates, fetchQuote, googleCandidates, toYahooSymbol } from './quotes';

function json(body: unknown, status = 200): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

describe('fetchFxRates', () => {
  it('inverts the quote direction and rounds to six decimals', async () => {
    // Frankfurter gives CHF→USD; the app stores USD→CHF.
    const r = await fetchFxRates('CHF', ['USD'], undefined, async () =>
      json({ date: '2026-08-28', rates: { USD: 1.1521 } }),
    );
    expect(r.rates.USD).toBe(0.86798);
    expect(String(r.rates.USD)).not.toMatch(/\d{8,}/);
    expect(r.asOf).toBe('2026-08-28');
    expect(r.missing).toEqual([]);
  });

  it('reports a currency the service does not cover instead of throwing', async () => {
    const r = await fetchFxRates('CHF', ['USD', 'XYZ'], undefined, async () =>
      json({ date: '2026-08-28', rates: { USD: 1.1521 } }),
    );
    expect(r.rates.USD).toBeCloseTo(0.86798, 6);
    expect(r.missing).toEqual(['XYZ']);
  });

  it('skips the request when only the base currency is asked for', async () => {
    let called = false;
    const r = await fetchFxRates('CHF', ['CHF'], undefined, async () => {
      called = true;
      return json({});
    });
    expect(called).toBe(false);
    expect(r.rates).toEqual({});
  });

  it('throws when every source fails', async () => {
    await expect(
      fetchFxRates('CHF', ['USD'], undefined, async () => json({}, 503)),
    ).rejects.toThrow(/503/);
  });

  it('falls back to Yahoo Finance when Frankfurter cannot be reached', async () => {
    const r = await fetchFxRates('CHF', ['USD', 'EUR'], undefined, async (url) => {
      if (url.startsWith('https://api.frankfurter.dev')) throw new TypeError('Failed to fetch');
      if (url.includes('USDCHF=X')) return json(chart({ regularMarketPrice: 0.8505, currency: 'CHF' }));
      return json({ chart: { result: null, error: { code: 'Not Found' } } }, 404);
    });
    // Yahoo's USDCHF=X is already CHF per USD — no inversion.
    expect(r.rates).toEqual({ USD: 0.8505 });
    expect(r.missing).toEqual(['EUR']);
    expect(r.source).toBe('Yahoo Finance');
  });
});

const chart = (meta: Record<string, unknown>) => ({
  chart: { result: [{ meta }], error: null },
});

describe('toYahooSymbol', () => {
  it('converts old Stooq symbols and upper-cases Yahoo ones', () => {
    expect(toYahooSymbol('swda.uk')).toBe('SWDA.L');
    expect(toYahooSymbol('iusn.de')).toBe('IUSN.DE');
    expect(toYahooSymbol('aapl.us')).toBe('AAPL');
    expect(toYahooSymbol(' chspi.sw ')).toBe('CHSPI.SW');
    expect(toYahooSymbol('IUSN.DE')).toBe('IUSN.DE');
  });
});

describe('googleCandidates', () => {
  it('maps Yahoo suffixes to Google exchanges', () => {
    expect(googleCandidates('SWDA.L')).toEqual(['SWDA:LON']);
    expect(googleCandidates('iusn.de')).toEqual(['IUSN:ETR']);
    expect(googleCandidates('swda.uk')).toEqual(['SWDA:LON']); // old Stooq form
    expect(googleCandidates('CHSPI.SW')).toEqual(['CHSPI:SWX']);
    expect(googleCandidates('0700.HK')).toEqual(['700:HKG']);
  });

  it('passes a Google symbol through and tries each US exchange for a bare ticker', () => {
    expect(googleCandidates(' aapl:nasdaq ')).toEqual(['AAPL:NASDAQ']);
    expect(googleCandidates('VTI')).toContain('VTI:NYSEARCA');
    expect(googleCandidates('VTI')[0]).toBe('VTI:NASDAQ');
  });

  it('returns nothing for an exchange Google does not list', () => {
    expect(googleCandidates('X.ZZ')).toEqual([]);
  });
});

describe('fetchQuote', () => {
  // A fresh fetch function per test, so each gets its own batch.
  function apify(rows: unknown, status = 200) {
    const calls: { url: string; body: { queries: string[] } }[] = [];
    const impl = async (url: string, init?: RequestInit) => {
      calls.push({ url, body: JSON.parse(String(init?.body)) });
      return json(rows, status);
    };
    return { impl, calls };
  }

  it('reads price, currency and date from the actor dataset', async () => {
    const { impl, calls } = apify([
      {
        search_parameters: { q: 'EUNL:ETR' },
        quote: { price: '€89.84', extracted_price: 89.84, currency: '€', date: '2026-11-27' },
      },
    ]);
    const q = await fetchQuote('eunl.de', undefined, impl);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('/api/apify/run');
    expect(calls[0].body.queries).toEqual(['EUNL:ETR']);
    expect(q).toEqual({ symbol: 'EUNL:ETR', price: 89.84, currency: 'EUR', asOf: '2026-11-27' });
  });

  it('converts London prices quoted in pence to pounds', async () => {
    const { impl } = apify([{ q: 'SWDA:LON', quote: { price: 'GBX 7,810.50' } }]);
    const q = await fetchQuote('SWDA.L', undefined, impl);
    expect(q.price).toBe(78.105);
    expect(q.currency).toBe('GBP');
  });

  it('takes a "$" price currency from the exchange', async () => {
    const { impl } = apify([{ symbol: 'VTI:NYSEARCA', price: '$301.20', currency: '$' }]);
    const q = await fetchQuote('VTI', undefined, impl);
    expect(q).toMatchObject({ symbol: 'VTI:NYSEARCA', price: 301.2, currency: 'USD' });
  });

  it('combines calls made together into one actor run', async () => {
    const { impl, calls } = apify([
      { q: 'SWDA:LON', quote: { extracted_price: 78.1, currency: 'GBP' } },
      { q: 'IUSN:ETR', quote: { extracted_price: 6.2, currency: 'EUR' } },
    ]);
    const [a, b] = await Promise.all([
      fetchQuote('SWDA.L', undefined, impl),
      fetchQuote('IUSN.DE', undefined, impl),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.queries).toEqual(['SWDA:LON', 'IUSN:ETR']);
    expect(a.price).toBe(78.1);
    expect(b.price).toBe(6.2);
  });

  it('rejects a symbol the provider does not know', async () => {
    const { impl } = apify([]);
    await expect(fetchQuote('NOPE.DE', undefined, impl)).rejects.toThrow(
      /not a symbol Google Finance knows/,
    );
  });

  it('rejects a listing with no current price, passing on the actor error', async () => {
    const { impl } = apify([{ q: 'X:ETR', error: 'No results found' }]);
    await expect(fetchQuote('X.DE', undefined, impl)).rejects.toThrow(/No results found/);
  });

  it('explains a missing or wrong API token', async () => {
    const { impl } = apify({ error: { type: 'token-not-provided' } }, 401);
    await expect(fetchQuote('X.DE', undefined, impl)).rejects.toThrow(/APIFY_TOKEN/);
  });

  it('reports rate limiting in plain words', async () => {
    const { impl } = apify({}, 429);
    await expect(fetchQuote('X.DE', undefined, impl)).rejects.toThrow(/rate-limiting/);
  });

  it('rejects an empty symbol before making a request', async () => {
    const { impl, calls } = apify([]);
    await expect(fetchQuote('  ', undefined, impl)).rejects.toThrow(/No quote symbol/);
    expect(calls).toHaveLength(0);
  });

  it('surfaces any other HTTP error', async () => {
    const { impl } = apify({}, 500);
    await expect(fetchQuote('X.DE', undefined, impl)).rejects.toThrow(/500/);
  });
});

describe('currencyMismatch', () => {
  it('flags a price in another currency than the position', () => {
    expect(currencyMismatch({ symbol: 'SWDA.L', price: 1, currency: 'GBP' }, 'usd')).toMatch(
      /quoted in GBP, but the position is in USD/,
    );
  });

  it('accepts a match, or a quote with no currency', () => {
    expect(currencyMismatch({ symbol: 'A', price: 1, currency: 'USD' }, 'usd')).toBeNull();
    expect(currencyMismatch({ symbol: 'A', price: 1 }, 'USD')).toBeNull();
  });
});
