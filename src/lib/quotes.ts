/**
 * Optional live data. Everything here is best-effort: the app is fully usable
 * with manual entry, and every failure is surfaced rather than swallowed.
 */

export interface FxResult {
  rates: Record<string, number>;
  asOf: string;
  /** Currencies that were asked for but which the service did not return. */
  missing: string[];
  /** Where the rates came from, for the refresh report. */
  source: string;
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

const defaultFetch: FetchLike = (i, init) => fetch(i, init);

/** Frankfurter's current address (ECB reference rates, no key, CORS-enabled). */
export const FRANKFURTER_URL = 'https://api.frankfurter.dev/v1/latest';

/**
 * Fetches exchange rates: ECB reference rates from Frankfurter, falling back to
 * Yahoo Finance when Frankfurter cannot be reached or answers with an error.
 *
 * Returns units of `base` per 1 unit of each symbol — the direction this app
 * stores rates in.
 *
 * A currency the service does not cover is reported in `missing` rather than
 * throwing, so one unknown currency cannot discard the rates that did arrive.
 * Only a failure of every source throws.
 */
export async function fetchFxRates(
  base: string,
  symbols: string[],
  signal?: AbortSignal,
  fetchImpl: FetchLike = defaultFetch,
): Promise<FxResult> {
  const b = base.toUpperCase();
  const wanted = symbols.map((s) => s.toUpperCase()).filter((s) => s && s !== b);
  if (wanted.length === 0) {
    return { rates: {}, asOf: today(), missing: [], source: 'ECB reference rates' };
  }

  try {
    return await fetchFrankfurter(b, wanted, signal, fetchImpl);
  } catch (e) {
    if (signal?.aborted) throw e;
    const fallback = await fetchYahooFx(b, wanted, signal, fetchImpl);
    // Yahoo answering nothing at all means the original failure is the story.
    if (Object.keys(fallback.rates).length === 0) throw e;
    return fallback;
  }
}

async function fetchFrankfurter(
  base: string,
  wanted: string[],
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike,
): Promise<FxResult> {
  const url = `${FRANKFURTER_URL}?base=${encodeURIComponent(base)}&symbols=${encodeURIComponent(
    wanted.join(','),
  )}`;

  const res = await fetchImpl(url, { signal });
  if (!res.ok) throw new Error(`Exchange-rate service returned ${res.status}.`);
  const data = (await res.json()) as { rates?: Record<string, number>; date?: string };
  if (!data.rates) throw new Error('Exchange-rate service returned no rates.');

  const rates: Record<string, number> = {};
  for (const [code, perBase] of Object.entries(data.rates)) {
    // perBase = how many `code` you get for 1 base; we store base per 1 code.
    if (Number.isFinite(perBase) && perBase > 0) rates[code] = round6(1 / perBase);
  }
  return {
    rates,
    asOf: data.date ?? today(),
    missing: wanted.filter((c) => !(c in rates)),
    source: 'ECB reference rates',
  };
}

/** Yahoo quotes `USDCHF=X` as CHF per 1 USD — already the direction we store. */
async function fetchYahooFx(
  base: string,
  wanted: string[],
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike,
): Promise<FxResult> {
  const results = await Promise.allSettled(
    wanted.map((code) => fetchYahooChart(`${code}${base}=X`, signal, fetchImpl)),
  );
  const rates: Record<string, number> = {};
  let asOf: string | undefined;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      rates[wanted[i]] = round6(r.value.price);
      asOf ??= r.value.asOf;
    }
  });
  return {
    rates,
    asOf: asOf ?? today(),
    missing: wanted.filter((c) => !(c in rates)),
    source: 'Yahoo Finance',
  };
}

// Inverting produces a long float tail (0.867980210051…), and these land in a
// visible input, so they are rounded to the six decimals FX is quoted to.
function round6(n: number): number {
  return Math.round(n * 1e6) / 1e6;
}

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export interface QuoteResult {
  symbol: string;
  price: number;
  /** ISO code the price is in, as the provider reports it (pence already converted). */
  currency?: string;
  asOf?: string;
}

/**
 * Old Stooq-style symbols (`swda.uk`, `aapl.us`) mapped to Yahoo's
 * (`SWDA.L`, `AAPL`), so positions saved before the switch keep working.
 */
const STOOQ_TO_YAHOO: Record<string, string> = {
  uk: '.L',
  de: '.DE',
  us: '',
  jp: '.T',
  hk: '.HK',
};

/** Normalises a symbol to Yahoo's form: upper case, Yahoo exchange suffix. */
export function toYahooSymbol(symbol: string): string {
  const s = symbol.trim().replace(/\s+/g, '');
  const m = /^(.+)\.([a-z]{2})$/.exec(s);
  if (m && m[2] in STOOQ_TO_YAHOO) return (m[1] + STOOQ_TO_YAHOO[m[2]]).toUpperCase();
  return s.toUpperCase();
}

/**
 * Some exchanges quote in a minor unit — London in pence ("GBp"). Prices are
 * converted to the major unit so they match the position's currency.
 */
const MINOR_UNITS: Record<string, { currency: string; divisor: number }> = {
  GBp: { currency: 'GBP', divisor: 100 },
  GBX: { currency: 'GBP', divisor: 100 },
  ZAc: { currency: 'ZAR', divisor: 100 },
  ILA: { currency: 'ILS', divisor: 100 },
};

/**
 * Fetches a last price from Google Finance, via an Apify actor (see
 * `fetchGoogleQuotes`). Calls made in the same moment — a refresh asks for
 * every position at once — are combined into one actor run, because each run
 * takes seconds to start and is billed.
 *
 * `symbol` may be in Yahoo form (`SWDA.L`, `AAPL`) or Google form
 * (`SWDA:LON`); the returned `symbol` is the Google form that answered, so
 * remembering it makes the next refresh a single lookup.
 */
export function fetchQuote(
  symbol: string,
  signal?: AbortSignal,
  fetchImpl: FetchLike = defaultFetch,
): Promise<QuoteResult> {
  const candidates = googleCandidates(symbol);
  if (candidates.length === 0) return Promise.reject(new Error('No quote symbol set.'));
  return batcherFor(fetchImpl).request(symbol.trim(), candidates, signal);
}

/** The Apify actor endpoint, proxied so the API token never reaches the browser. */
export const APIFY_PROXY_URL = '/api/apify/run';

/**
 * Yahoo exchange suffix → Google Finance exchange code, and the currency the
 * venue quotes in where there is only one (London lists in several).
 */
const GOOGLE_EXCHANGES: Record<string, { code: string; currency?: string }> = {
  L: { code: 'LON' },
  DE: { code: 'ETR', currency: 'EUR' },
  F: { code: 'FRA', currency: 'EUR' },
  SW: { code: 'SWX', currency: 'CHF' },
  AS: { code: 'AMS', currency: 'EUR' },
  PA: { code: 'EPA', currency: 'EUR' },
  BR: { code: 'EBR', currency: 'EUR' },
  LS: { code: 'ELI', currency: 'EUR' },
  MI: { code: 'BIT', currency: 'EUR' },
  MC: { code: 'BME', currency: 'EUR' },
  VI: { code: 'VIE', currency: 'EUR' },
  HE: { code: 'HEL', currency: 'EUR' },
  ST: { code: 'STO', currency: 'SEK' },
  CO: { code: 'CPH', currency: 'DKK' },
  OL: { code: 'OSL', currency: 'NOK' },
  TO: { code: 'TSE', currency: 'CAD' },
  T: { code: 'TYO', currency: 'JPY' },
  HK: { code: 'HKG', currency: 'HKD' },
  AX: { code: 'ASX', currency: 'AUD' },
};

const US_EXCHANGES = ['NASDAQ', 'NYSE', 'NYSEARCA', 'NYSEAMERICAN', 'BATS'];

/** Currency implied by a Google exchange code, where it is unambiguous. */
const EXCHANGE_CURRENCY: Record<string, string> = {
  ...Object.fromEntries(
    Object.values(GOOGLE_EXCHANGES)
      .filter((e) => e.currency)
      .map((e) => [e.code, e.currency!]),
  ),
  ...Object.fromEntries(US_EXCHANGES.map((e) => [e, 'USD'])),
};

/**
 * Google Finance symbols worth asking for, most likely first.
 *
 * Google wants `TICKER:EXCHANGE`. A Yahoo suffix maps to one exchange; a bare
 * ticker is a US listing on Yahoo, but Google needs to be told which US
 * exchange, so each is tried.
 */
export function googleCandidates(symbol: string): string[] {
  // Yahoo form first, which also upper-cases and converts old Stooq symbols.
  const y = toYahooSymbol(symbol);
  if (!y) return [];
  if (/^[^:]+:[A-Z]+$/.test(y)) return [y];
  const m = /^(.+)\.([A-Z]{1,2})$/.exec(y);
  if (m) {
    const ex = GOOGLE_EXCHANGES[m[2]];
    if (!ex) return [];
    // Google drops Hong Kong's leading zeros: 0700.HK is 700:HKG.
    const ticker = ex.code === 'HKG' ? m[1].replace(/^0+(?=\d)/, '') : m[1];
    return [`${ticker}:${ex.code}`];
  }
  return US_EXCHANGES.map((e) => `${y}:${e}`);
}

/**
 * Runs the Google Finance actor once for every symbol given and reads the
 * dataset it produces. Symbols the actor returned nothing usable for are
 * absent from the map; an HTTP failure throws.
 */
export async function fetchGoogleQuotes(
  symbols: string[],
  signal?: AbortSignal,
  fetchImpl: FetchLike = defaultFetch,
): Promise<Map<string, QuoteResult | Error>> {
  const res = await fetchImpl(APIFY_PROXY_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ queries: symbols, window: '1D' }),
    signal,
  });
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      'Apify rejected the request — set APIFY_TOKEN in .env.local and restart the dev server (see README).',
    );
  }
  if (res.status === 402) {
    throw new Error('Your Apify account has run out of credit, so no prices could be fetched.');
  }
  if (res.status === 408) {
    throw new Error('The Google Finance run on Apify took too long. Try again in a minute.');
  }
  if (res.status === 429) {
    throw new Error('Apify is rate-limiting requests right now. Try again in a minute.');
  }
  if (!res.ok) throw new Error(`Quote service returned ${res.status}.`);

  let items: unknown;
  try {
    items = await res.json();
  } catch {
    throw new Error('Quote service returned something that is not JSON.');
  }
  if (!Array.isArray(items)) throw new Error('Quote service returned no results.');

  const out = new Map<string, QuoteResult | Error>();
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const symbol =
      symbols.find((s) => mentions(item, s, 0)) ?? (symbols.length === 1 ? symbols[0] : undefined);
    if (!symbol || out.get(symbol) && !(out.get(symbol) instanceof Error)) continue;
    out.set(symbol, readGoogleItem(item as Record<string, unknown>, symbol));
  }
  return out;
}

/** True when `value` contains the string `symbol` anywhere (a few levels deep). */
function mentions(value: unknown, symbol: string, depth: number): boolean {
  if (typeof value === 'string') return value.trim().toUpperCase() === symbol;
  if (depth > 3 || !value || typeof value !== 'object') return false;
  return Object.values(value).some((v) => mentions(v, symbol, depth + 1));
}

const PRICE_KEYS = ['extracted_price', 'price', 'current_price', 'last_price', 'regularMarketPrice'];
const QUOTE_KEYS = ['quote', 'summary', 'Quote', 'data'];

/** One dataset row → a quote, or an Error saying why it is not one. */
function readGoogleItem(item: Record<string, unknown>, symbol: string): QuoteResult | Error {
  const sections = [
    ...QUOTE_KEYS.map((k) => item[k]).filter(
      (v): v is Record<string, unknown> => Boolean(v) && typeof v === 'object' && !Array.isArray(v),
    ),
    item,
  ];

  let raw: unknown;
  let section: Record<string, unknown> = item;
  for (const sec of sections) {
    const key = PRICE_KEYS.find((k) => parseNumber(sec[k]) !== undefined);
    if (key) {
      raw = sec[key];
      section = sec;
      break;
    }
  }
  const parsed = parseNumber(raw);
  if (parsed === undefined || parsed <= 0) {
    const err = item.error ?? item.Error;
    return new Error(
      typeof err === 'string' && err.trim()
        ? `"${symbol}": ${err.trim()}`
        : `"${symbol}" has no current price on Google Finance.`,
    );
  }

  const exchange = symbol.split(':')[1];
  let price = parsed;
  let currency = readCurrency(section.currency ?? item.currency, typeof raw === 'string' ? raw : '', exchange);
  const minor = currency ? MINOR_UNITS[currency] : undefined;
  if (minor) {
    price = price / minor.divisor;
    currency = minor.currency;
  }
  const date = section.date ?? item.fetched_at ?? item.fetchedAt;
  return {
    symbol,
    price: Math.round(price * 1e6) / 1e6,
    currency: currency?.toUpperCase(),
    asOf: typeof date === 'string' && /^\d{4}-\d{2}-\d{2}/.test(date) ? date.slice(0, 10) : undefined,
  };
}

/** 123.4, "123.4", "$1,234.50", "GBX 7,810.50" → a number. */
function parseNumber(v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isFinite(v) ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const m = /-?\d[\d,]*(?:\.\d+)?/.exec(v);
  if (!m) return undefined;
  const n = Number(m[0].replace(/,/g, ''));
  return Number.isFinite(n) ? n : undefined;
}

const CURRENCY_SIGNS: Record<string, string> = {
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY',
  'HK$': 'HKD',
  'CA$': 'CAD',
  'A$': 'AUD',
  'US$': 'USD',
};

/**
 * Google often gives a sign ("$") rather than a code. A sign that names one
 * currency is translated; "$" is taken from the exchange; and anything still
 * unclear is left unknown rather than guessed.
 */
function readCurrency(field: unknown, priceText: string, exchange?: string): string | undefined {
  const candidates = [typeof field === 'string' ? field.trim() : '', priceText.replace(/[\d.,\s-]/g, '')];
  for (const c of candidates) {
    if (!c) continue;
    if (c in MINOR_UNITS) return c;
    if (/^[A-Za-z]{3}$/.test(c)) return c.toUpperCase();
    if (c in CURRENCY_SIGNS) return CURRENCY_SIGNS[c];
  }
  // "$" (or no sign at all) is read from the venue: NASDAQ is USD, TSE CAD.
  return exchange ? EXCHANGE_CURRENCY[exchange] : undefined;
}

interface Pending {
  candidates: string[];
  resolve: (q: QuoteResult) => void;
  reject: (e: unknown) => void;
  signal?: AbortSignal;
  label: string;
}

/** How long to wait for more requests to join a run before starting it. */
const BATCH_WINDOW_MS = 30;

class QuoteBatcher {
  private queue: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly fetchImpl: FetchLike) {}

  request(label: string, candidates: string[], signal?: AbortSignal): Promise<QuoteResult> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(abortError());
        return;
      }
      const entry: Pending = { candidates, resolve, reject, signal, label };
      signal?.addEventListener('abort', () => reject(abortError()), { once: true });
      this.queue.push(entry);
      this.timer ??= setTimeout(() => void this.flush(), BATCH_WINDOW_MS);
    });
  }

  private async flush(): Promise<void> {
    const batch = this.queue.filter((p) => !p.signal?.aborted);
    this.queue = [];
    this.timer = undefined;
    if (batch.length === 0) return;

    // The run is cancelled only once every caller waiting on it has given up.
    const controller = new AbortController();
    const signals = batch.map((p) => p.signal).filter((s): s is AbortSignal => Boolean(s));
    if (signals.length === batch.length) {
      const check = () => signals.every((s) => s.aborted) && controller.abort();
      signals.forEach((s) => s.addEventListener('abort', check, { once: true }));
    }

    const symbols = [...new Set(batch.flatMap((p) => p.candidates))];
    let results: Map<string, QuoteResult | Error>;
    try {
      results = await fetchGoogleQuotes(symbols, controller.signal, this.fetchImpl);
    } catch (e) {
      batch.forEach((p) => p.reject(e));
      return;
    }
    for (const p of batch) {
      const hit = p.candidates.map((c) => results.get(c)).find((r) => r && !(r instanceof Error));
      if (hit) {
        p.resolve(hit as QuoteResult);
        continue;
      }
      const err = p.candidates.map((c) => results.get(c)).find((r) => r instanceof Error);
      p.reject(
        err ??
          new Error(
            p.candidates.length === 1
              ? `"${p.candidates[0]}" is not a symbol Google Finance knows.`
              : `Google Finance knows none of ${p.candidates.join(', ')}.`,
          ),
      );
    }
  }
}

const batchers = new WeakMap<FetchLike, QuoteBatcher>();

function batcherFor(fetchImpl: FetchLike): QuoteBatcher {
  let b = batchers.get(fetchImpl);
  if (!b) {
    b = new QuoteBatcher(fetchImpl);
    batchers.set(fetchImpl, b);
  }
  return b;
}

function abortError(): Error {
  return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' });
}

async function fetchYahooChart(
  symbol: string,
  signal: AbortSignal | undefined,
  fetchImpl: FetchLike,
): Promise<QuoteResult> {
  // `=` stays literal: Yahoo FX symbols look like USDCHF=X.
  const path = encodeURIComponent(symbol).replace(/%3D/g, '=');
  const url = `/api/yahoo/v8/finance/chart/${path}?range=1d&interval=1d`;
  const res = await fetchImpl(url, { signal });
  if (res.status === 429) {
    throw new Error('Yahoo Finance is rate-limiting requests right now. Try again in a minute.');
  }

  let data: YahooChart | undefined;
  try {
    data = (await res.json()) as YahooChart;
  } catch {
    data = undefined;
  }
  const result = data?.chart?.result?.[0];
  if (!res.ok || !result) {
    if (res.status === 404 || data?.chart?.error?.code === 'Not Found') {
      throw new Error(`"${symbol}" is not a symbol Yahoo Finance knows.`);
    }
    throw new Error(`Quote service returned ${res.status}.`);
  }

  const meta = result.meta ?? {};
  let price = Number(meta.regularMarketPrice);
  if (!Number.isFinite(price) || price <= 0) {
    throw new Error(`"${symbol}" has no current price on Yahoo Finance.`);
  }
  let currency = meta.currency || undefined;
  const minor = currency ? MINOR_UNITS[currency] : undefined;
  if (minor) {
    price = price / minor.divisor;
    currency = minor.currency;
  }
  return {
    symbol,
    price: Math.round(price * 1e6) / 1e6,
    currency: currency?.toUpperCase(),
    asOf: meta.regularMarketTime
      ? new Date(meta.regularMarketTime * 1000).toISOString().slice(0, 10)
      : undefined,
  };
}

interface YahooChart {
  chart?: {
    result?: {
      meta?: { regularMarketPrice?: number; currency?: string; regularMarketTime?: number };
    }[] | null;
    error?: { code?: string; description?: string } | null;
  };
}

/**
 * A price in the wrong currency would silently corrupt every number in the
 * plan, so a mismatch is an error the user has to resolve, never converted.
 */
export function currencyMismatch(quote: QuoteResult, positionCurrency: string): string | null {
  const want = positionCurrency.trim().toUpperCase();
  if (!quote.currency || !want || quote.currency === want) return null;
  return `"${quote.symbol}" is quoted in ${quote.currency}, but the position is in ${want}. Change the position's currency to ${quote.currency}, or use the symbol of a ${want} listing.`;
}
