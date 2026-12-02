import type { Portfolio } from '../types';
import { SAMPLE_PORTFOLIO } from './sample';
import { toYahooSymbol } from './quotes';
import { DEFAULT_REGION_PLAN, type RegionPlan } from './regions';

const KEY = 'aufteilungsrechner.portfolio.v1';
const THEME_KEY = 'aufteilungsrechner.theme';
const SANDBOX_KEY = 'aufteilungsrechner.sandbox.v1';
const TAB_KEY = 'aufteilungsrechner.tab';
const REGION_PLAN_KEY = 'aufteilungsrechner.region-plan.v1';

/** The real portfolio, or the sandbox copy for trying out changes. */
export type Tab = 'portfolio' | 'sandbox' | 'region';

export type Theme = 'light' | 'dark' | 'system';

/**
 * Fills in anything a stored or imported portfolio is missing, so an older or
 * hand-edited file never crashes the app.
 */
export function hydrate(raw: unknown): Portfolio {
  const input = (raw ?? {}) as Partial<Portfolio> & { settings?: { cash?: unknown } };
  const s = (input.settings ?? {}) as Partial<Portfolio['settings']> & { cash?: unknown };
  const positions = Array.isArray(input.positions) ? input.positions : [];
  const baseCurrency = (s.baseCurrency || 'CHF').toUpperCase();

  // v1 → v2: a single `cash` number becomes a base-currency balance. Fees keep
  // their numbers and are simply re-read as the position's own currency, which
  // is what a v1 file most likely meant for a single-currency portfolio.
  const balances = sanitizeBalances(s.cashBalances);
  if (Object.keys(balances).length === 0 && num(s.cash, 0) > 0) {
    balances[baseCurrency] = num(s.cash, 0);
  }

  return {
    version: 2,
    name: typeof input.name === 'string' && input.name ? input.name : 'Portfolio',
    settings: {
      baseCurrency,
      cashBalances: balances,
      fxRates: sanitizeRates(s.fxRates),
      rounding:
        s.rounding === 'floor' || s.rounding === 'nearest' ? s.rounding : 'truncate',
      allowSell: s.allowSell ?? true,
      feeMode: s.feeMode === 'traded' ? 'traded' : 'all',
      allowFractionalShares: s.allowFractionalShares ?? false,
      useLeftoverCash: s.useLeftoverCash ?? true,
      conversionSpread: num(s.conversionSpread, 0.0025),
      conversionFee: num(s.conversionFee, 0),
      driftTolerance: Math.max(0, num(s.driftTolerance, 0.005)),
    },
    pricesUpdatedAt:
      typeof input.pricesUpdatedAt === 'string' && !Number.isNaN(Date.parse(input.pricesUpdatedAt))
        ? input.pricesUpdatedAt
        : undefined,
    positions: positions.map((p, i) => ({
      id: typeof p?.id === 'string' && p.id ? p.id : `p_${i}_${Math.random().toString(36).slice(2, 8)}`,
      ticker: String(p?.ticker ?? ''),
      name: String(p?.name ?? ''),
      isin: p?.isin ? String(p.isin) : undefined,
      currency: String(p?.currency || s.baseCurrency || 'CHF'),
      unitPrice: num(p?.unitPrice, 0),
      shares: num(p?.shares, 0),
      targetWeight: num(p?.targetWeight, 0),
      fee: num(p?.fee, 0),
      // Symbols saved in the old Stooq form (swda.uk) are converted to Yahoo's.
      quoteSymbol: p?.quoteSymbol ? migrateSymbol(String(p.quoteSymbol), p?.currency) : undefined,
      locked: Boolean(p?.locked),
      exposureProfile: p?.exposureProfile ? String(p.exposureProfile) : undefined,
    })),
  };
}

/**
 * SWDA.L is the GBP line of iShares Core MSCI World, so it never matches a
 * USD-priced position; IWDA.L is the same fund's USD line.
 */
function migrateSymbol(raw: string, currency: unknown): string | undefined {
  const symbol = toYahooSymbol(raw);
  if (symbol === 'SWDA.L' && String(currency ?? '').toUpperCase() === 'USD') return 'IWDA.L';
  return symbol || undefined;
}

function num(v: unknown, fallback: number): number {
  const n = typeof v === 'string' ? Number(v) : (v as number);
  return Number.isFinite(n) ? n : fallback;
}

/** Cash balances: uppercase codes, finite non-negative amounts. */
function sanitizeBalances(balances: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (balances && typeof balances === 'object') {
    for (const [k, v] of Object.entries(balances as Record<string, unknown>)) {
      const n = num(v, NaN);
      if (Number.isFinite(n) && n >= 0) out[k.toUpperCase()] = n;
    }
  }
  return out;
}

function sanitizeRates(rates: unknown): Record<string, number> {
  const out: Record<string, number> = {};
  if (rates && typeof rates === 'object') {
    for (const [k, v] of Object.entries(rates as Record<string, unknown>)) {
      const n = num(v, NaN);
      if (Number.isFinite(n) && n > 0) out[k.toUpperCase()] = n;
    }
  }
  return out;
}

export function loadPortfolio(): Portfolio {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return SAMPLE_PORTFOLIO;
    return hydrate(JSON.parse(raw));
  } catch {
    // Private browsing, blocked site data, or corrupt JSON — start fresh.
    return SAMPLE_PORTFOLIO;
  }
}

export function savePortfolio(portfolio: Portfolio): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(portfolio));
  } catch {
    /* storage unavailable; the app still works for this session */
  }
}

/**
 * The sandbox: a separate copy of the portfolio to try allocations on. Null
 * when none has been made yet, so the caller can copy the real portfolio.
 */
export function loadSandbox(): Portfolio | null {
  try {
    const raw = localStorage.getItem(SANDBOX_KEY);
    return raw ? hydrate(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

export function saveSandbox(portfolio: Portfolio): void {
  try {
    localStorage.setItem(SANDBOX_KEY, JSON.stringify(portfolio));
  } catch {
    /* ignore */
  }
}

/** A deep copy of the portfolio, so edits to one never reach the other. */
export function copyPortfolio(portfolio: Portfolio): Portfolio {
  return hydrate(JSON.parse(JSON.stringify(portfolio)));
}

export function loadTab(): Tab {
  try {
    const stored = localStorage.getItem(TAB_KEY);
    return stored === 'sandbox' || stored === 'region' ? stored : 'portfolio';
  } catch {
    return 'portfolio';
  }
}

export function saveTab(tab: Tab): void {
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* ignore */
  }
}

/** The By region tab's targets and pins, kept apart from every portfolio. */
export function loadRegionPlan(): RegionPlan {
  try {
    const raw = JSON.parse(localStorage.getItem(REGION_PLAN_KEY) ?? 'null') as Partial<RegionPlan> | null;
    if (!raw || typeof raw !== 'object') return structuredClone(DEFAULT_REGION_PLAN);
    const targets = { ...DEFAULT_REGION_PLAN.targets };
    for (const id of Object.keys(targets) as (keyof RegionPlan['targets'])[]) {
      const v = raw.targets?.[id];
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) targets[id] = v;
    }
    const pinned: Record<string, number> = {};
    for (const [id, v] of Object.entries(raw.pinned ?? {})) {
      if (typeof v === 'number' && Number.isFinite(v) && v >= 0) pinned[id] = v;
    }
    return { targets, pinned };
  } catch {
    return structuredClone(DEFAULT_REGION_PLAN);
  }
}

export function saveRegionPlan(plan: RegionPlan): void {
  try {
    localStorage.setItem(REGION_PLAN_KEY, JSON.stringify(plan));
  } catch {
    /* ignore */
  }
}

export function loadTheme(): Theme {
  try {
    const stored = localStorage.getItem(THEME_KEY);
    if (stored === 'light' || stored === 'dark' || stored === 'system') return stored;
  } catch {
    /* ignore */
  }
  return 'system';
}

/** What a theme choice resolves to right now. */
export function resolveTheme(theme: Theme): 'light' | 'dark' {
  if (theme !== 'system') return theme;
  try {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

export function saveTheme(theme: Theme): void {
  try {
    localStorage.setItem(THEME_KEY, theme);
  } catch {
    /* ignore */
  }
}

export function downloadFile(filename: string, contents: string, mime: string): void {
  const blob = new Blob([contents], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
