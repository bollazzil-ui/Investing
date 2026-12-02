/**
 * Geographic targets: set the regional mix you want, and work out the
 * position weights that come closest to it.
 *
 * Each position's region mix comes from its exposure profile (see
 * `exposure.ts`). A broad ETF spreads across several regions, so the weights
 * are found with a small constrained least-squares solve rather than a lookup:
 *
 *   minimise  ‖A·w − target‖² + λ·Σ (wᵢ − refᵢ)² / refᵢ
 *   subject to w ≥ 0, Σw = what is left after pinned and fixed positions
 *
 * where column i of A is position i's region mix. The small λ term only breaks
 * ties — e.g. two MSCI World ETFs — in favour of the weights you already have.
 * Dividing by refᵢ makes it scale look-alikes together, so a 3:1 split stays
 * 3:1 instead of moving both by the same amount.
 */
import type { Position } from '../types';
import { profileFor } from './exposure';

export type RegionId = 'usa' | 'europe' | 'apac' | 'em';

export interface Region {
  id: RegionId;
  label: string;
  hint: string;
}

export const REGIONS: Region[] = [
  { id: 'usa', label: 'USA', hint: 'United States' },
  {
    id: 'europe',
    label: 'Developed Europe',
    hint: 'UK, Switzerland, eurozone, Nordics',
  },
  {
    id: 'apac',
    label: 'Developed Asia-Pacific & Canada',
    hint: 'Japan, Australia, Hong Kong, Singapore, New Zealand, Israel, Canada',
  },
  {
    id: 'em',
    label: 'Emerging markets',
    hint: 'China, India, Taiwan, Korea, Brazil and other emerging markets',
  },
];

const REGION_IDS = REGIONS.map((r) => r.id);

const DEVELOPED_EUROPE = new Set([
  'GB', 'CH', 'FR', 'DE', 'NL', 'ES', 'IT', 'BE', 'FI', 'IE', 'AT', 'PT', 'SE', 'DK', 'NO',
]);
const DEVELOPED_APAC = new Set(['JP', 'AU', 'NZ', 'HK', 'SG', 'IL', 'CA']);

/** Region of a country code, following MSCI's developed / emerging split. */
export function regionOf(country: string): RegionId {
  if (country === 'US') return 'usa';
  if (DEVELOPED_EUROPE.has(country)) return 'europe';
  if (DEVELOPED_APAC.has(country)) return 'apac';
  return 'em';
}

export type RegionMix = Record<RegionId, number>;

export function emptyMix(): RegionMix {
  return { usa: 0, europe: 0, apac: 0, em: 0 };
}

/** A position's region mix as fractions summing to 1, or null if unclassified. */
export function regionMixFor(position: Position): RegionMix | null {
  const profile = profileFor(position);
  if (!profile) return null;
  const total = Object.values(profile.countries).reduce((a, b) => a + b, 0);
  if (!(total > 0)) return null;
  const mix = emptyMix();
  for (const [code, w] of Object.entries(profile.countries)) {
    mix[regionOf(code)] += w / total;
  }
  return mix;
}

/**
 * The region mix of a set of amounts (position id → value), over the
 * classified part only. Unclassified value is reported separately.
 */
export function mixOf(
  positions: Position[],
  amounts: Record<string, number>,
): { mix: RegionMix; classified: number; unclassified: number } {
  const mix = emptyMix();
  let classified = 0;
  let unclassified = 0;
  for (const p of positions) {
    const amount = Math.max(0, amounts[p.id] ?? 0);
    if (amount === 0) continue;
    const m = regionMixFor(p);
    if (!m) {
      unclassified += amount;
      continue;
    }
    classified += amount;
    for (const r of REGION_IDS) mix[r] += m[r] * amount;
  }
  if (classified > 0) for (const r of REGION_IDS) mix[r] /= classified;
  return { mix, classified, unclassified };
}

/** What the user sets on the By region tab; saved on its own, never in a portfolio. */
export interface RegionPlan {
  /** Target per region, as fractions; normalised when used. */
  targets: RegionMix;
  /** Position id → weight (fraction) the solver must keep. */
  pinned: Record<string, number>;
}

export const DEFAULT_REGION_PLAN: RegionPlan = {
  targets: { usa: 0.5, europe: 0.2, apac: 0.15, em: 0.15 },
  pinned: {},
};

/** Why a position's weight was not chosen by the solver. */
export type FixedReason = 'pinned' | 'locked' | 'unclassified';

export interface RegionSolution {
  /** Position id → target weight (fractions, summing to 1). */
  weights: Record<string, number>;
  /** Positions the solver did not move, and why. */
  fixed: Record<string, FixedReason>;
  /** The region mix those weights produce, over the classified part. */
  achieved: RegionMix;
  /** The targets actually aimed for, normalised to sum to 1. */
  targets: RegionMix;
  /** Sum of the targets as entered, before normalising. */
  targetSum: number;
  /** Sum of pinned, locked and unclassified weights. */
  fixedSum: number;
  /** Regions the target asks for but no free position can supply. */
  unreachable: RegionId[];
}

const TIE_BREAK = 1e-4;
const ITERATIONS = 4000;

/**
 * Projects v onto { x ≥ 0, Σx = total } (Duchi et al., 2008).
 */
export function projectToSimplex(v: number[], total: number): number[] {
  if (v.length === 0) return [];
  if (!(total > 0)) return v.map(() => 0);
  const u = [...v].sort((a, b) => b - a);
  let cumulative = 0;
  let theta = 0;
  for (let i = 0; i < u.length; i += 1) {
    cumulative += u[i];
    const t = (cumulative - total) / (i + 1);
    if (u[i] - t > 0) theta = t;
  }
  return v.map((x) => Math.max(0, x - theta));
}

/**
 * Works out the position target weights that come closest to the regional
 * targets.
 *
 * - Pinned positions keep the weight given in `plan.pinned`.
 * - Locked positions are never traded, so they keep their own target weight.
 * - Unclassified positions (no exposure profile) keep their own target weight;
 *   the regional targets apply to the classified rest.
 * - Everything else is solved for.
 */
export function solveRegionWeights(positions: Position[], plan: RegionPlan): RegionSolution {
  const fixed: Record<string, FixedReason> = {};
  const weights: Record<string, number> = {};
  const mixes = new Map<string, RegionMix>();

  for (const p of positions) {
    const mix = regionMixFor(p);
    if (mix) mixes.set(p.id, mix);
    const pin = plan.pinned[p.id];
    if (pin !== undefined && Number.isFinite(pin)) {
      fixed[p.id] = 'pinned';
      weights[p.id] = Math.max(0, pin);
    } else if (p.locked) {
      fixed[p.id] = 'locked';
      weights[p.id] = Math.max(0, p.targetWeight);
    } else if (!mix) {
      fixed[p.id] = 'unclassified';
      weights[p.id] = Math.max(0, p.targetWeight);
    }
  }

  const fixedSum = Object.values(weights).reduce((a, b) => a + b, 0);
  const free = positions.filter((p) => !fixed[p.id]);
  const budget = Math.max(0, 1 - fixedSum);

  const targetSum = REGION_IDS.reduce((a, r) => a + Math.max(0, plan.targets[r] ?? 0), 0);
  const targets = emptyMix();
  for (const r of REGION_IDS) {
    targets[r] = targetSum > 0 ? Math.max(0, plan.targets[r] ?? 0) / targetSum : 0;
  }

  // The targets apply to the classified part of the portfolio. Unclassified
  // positions hold weight that is neither counted nor aimed for.
  const unclassifiedSum = positions
    .filter((p) => fixed[p.id] === 'unclassified')
    .reduce((a, p) => a + weights[p.id], 0);
  const classifiedSum = Math.max(0, 1 - unclassifiedSum);
  const goal = REGION_IDS.map((r) => targets[r] * classifiedSum);

  // What the fixed, classified positions already contribute.
  const base = REGION_IDS.map((r) =>
    positions
      .filter((p) => fixed[p.id] && fixed[p.id] !== 'unclassified')
      .reduce((a, p) => a + (mixes.get(p.id)?.[r] ?? 0) * weights[p.id], 0),
  );

  if (free.length > 0) {
    const cols = free.map((p) => REGION_IDS.map((r) => mixes.get(p.id)![r]));
    const refRaw = free.map((p) => Math.max(0, p.targetWeight));
    const refSum = refRaw.reduce((a, b) => a + b, 0);
    const ref =
      refSum > 0
        ? refRaw.map((x) => (x / refSum) * budget)
        : free.map(() => budget / free.length);

    // Positions with no weight yet get a floor, so they can still be bought.
    const penalty = ref.map((x) => TIE_BREAK / Math.max(x, 0.01));

    // Lipschitz constant of the gradient: 2(‖A‖² + max penalty), with ‖A‖²
    // bounded by the Frobenius norm. Each column sums to 1, so this stays small.
    const frob = cols.reduce((a, c) => a + c.reduce((s, x) => s + x * x, 0), 0);
    const step = 1 / (2 * (frob + Math.max(...penalty)));

    const gradient = (w: number[]) => {
      const residual = REGION_IDS.map(
        (_r, k) => base[k] + cols.reduce((a, c, i) => a + c[k] * w[i], 0) - goal[k],
      );
      return w.map(
        (wi, i) =>
          2 * cols[i].reduce((a, x, k) => a + x * residual[k], 0) +
          2 * penalty[i] * (wi - ref[i]),
      );
    };

    // Accelerated projected gradient (FISTA) with adaptive restart.
    let w = projectToSimplex(ref, budget);
    let y = w;
    let t = 1;
    for (let it = 0; it < ITERATIONS; it += 1) {
      const g = gradient(y);
      const next = projectToSimplex(
        y.map((yi, i) => yi - step * g[i]),
        budget,
      );
      const tNext = (1 + Math.sqrt(1 + 4 * t * t)) / 2;
      const momentum = (t - 1) / tNext;
      // Restart when the step goes against the momentum, which keeps FISTA
      // from oscillating on this flat, tie-broken problem.
      const restart = next.reduce((a, x, i) => a + (y[i] - x) * (x - w[i]), 0) > 0;
      y = restart ? next : next.map((x, i) => x + momentum * (x - w[i]));
      if (restart) t = 1;
      else t = tNext;
      const moved = next.reduce((a, x, i) => a + Math.abs(x - w[i]), 0);
      w = next;
      if (moved < 1e-12 && it > 10) break;
    }
    free.forEach((p, i) => {
      weights[p.id] = w[i];
    });
  }

  const achievedRaw = emptyMix();
  let achievedTotal = 0;
  for (const p of positions) {
    const mix = mixes.get(p.id);
    if (!mix) continue;
    achievedTotal += weights[p.id] ?? 0;
    for (const r of REGION_IDS) achievedRaw[r] += mix[r] * (weights[p.id] ?? 0);
  }
  const achieved = emptyMix();
  for (const r of REGION_IDS) achieved[r] = achievedTotal > 0 ? achievedRaw[r] / achievedTotal : 0;

  const unreachable = REGION_IDS.filter(
    (r) =>
      targets[r] > 0 &&
      !positions.some((p) => {
        const mix = mixes.get(p.id);
        if (!mix || mix[r] <= 0) return false;
        // A pinned or locked position can supply the region only at its fixed weight.
        return !fixed[p.id] || (fixed[p.id] !== 'unclassified' && weights[p.id] > 0);
      }),
  );

  return { weights, fixed, achieved, targets, targetSum, fixedSum, unreachable };
}

/** A copy of the positions with the solved weights as their targets. */
export function withRegionWeights(positions: Position[], solution: RegionSolution): Position[] {
  return positions.map((p) => ({ ...p, targetWeight: solution.weights[p.id] ?? 0 }));
}
