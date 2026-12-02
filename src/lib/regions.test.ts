import { describe, expect, it } from 'vitest';
import type { Position } from '../types';
import { COUNTRIES } from './exposure';
import {
  mixOf,
  projectToSimplex,
  regionMixFor,
  regionOf,
  solveRegionWeights,
  withRegionWeights,
} from './regions';

const pos = (over: Partial<Position>): Position => ({
  id: 'a',
  ticker: '',
  name: '',
  currency: 'USD',
  unitPrice: 1,
  shares: 1,
  targetWeight: 0,
  fee: 0,
  ...over,
});

const sumOf = (w: Record<string, number>) => Object.values(w).reduce((a, b) => a + b, 0);

const world = pos({ id: 'world', ticker: 'SWDA', targetWeight: 0.35 });
const exUs = pos({ id: 'exus', ticker: 'WXUS', exposureProfile: 'msci-world-ex-us', targetWeight: 0.25 });
const em = pos({ id: 'em', ticker: 'EIMI', targetWeight: 0.3 });
const small = pos({ id: 'small', ticker: 'IUSN', targetWeight: 0.1 });
const sp500 = pos({ id: 'us', ticker: 'CSPX', targetWeight: 0.5 });

describe('regions', () => {
  it('put every known country in a region', () => {
    for (const code of Object.keys(COUNTRIES)) expect(regionOf(code)).toBeTruthy();
    expect(regionOf('US')).toBe('usa');
    expect(regionOf('CH')).toBe('europe');
    expect(regionOf('JP')).toBe('apac');
    expect(regionOf('CA')).toBe('apac');
    expect(regionOf('CN')).toBe('em');
    expect(regionOf('KR')).toBe('em');
  });

  it('give a classified position a mix summing to 1', () => {
    const mix = regionMixFor(world)!;
    expect(mix.usa + mix.europe + mix.apac + mix.em).toBeCloseTo(1, 9);
    expect(mix.usa).toBeGreaterThan(0.7);
    expect(regionMixFor(pos({ ticker: 'XYZ' }))).toBeNull();
  });

  it('blend holdings by value and keep unclassified apart', () => {
    const { mix, classified, unclassified } = mixOf(
      [sp500, em, pos({ id: 'x', ticker: 'XYZ' })],
      { us: 600, em: 400, x: 100 },
    );
    expect(mix.usa).toBeCloseTo(0.6, 9);
    expect(mix.em).toBeCloseTo(0.4, 9);
    expect(classified).toBe(1000);
    expect(unclassified).toBe(100);
  });
});

describe('projectToSimplex', () => {
  it('lands on the simplex and leaves points already on it alone', () => {
    const p = projectToSimplex([0.5, -0.2, 0.9], 1);
    expect(p.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 12);
    expect(Math.min(...p)).toBeGreaterThanOrEqual(0);
    expect(projectToSimplex([0.25, 0.75], 1)).toEqual([0.25, 0.75]);
    expect(projectToSimplex([1, 2], 0)).toEqual([0, 0]);
  });
});

describe('solveRegionWeights', () => {
  it('hits a reachable target exactly', () => {
    const plan = { targets: { usa: 0.6, europe: 0, apac: 0, em: 0.4 }, pinned: {} };
    const s = solveRegionWeights([sp500, em], plan);
    expect(s.weights.us).toBeCloseTo(0.6, 4);
    expect(s.weights.em).toBeCloseTo(0.4, 4);
    expect(s.achieved.usa).toBeCloseTo(0.6, 4);
    expect(s.unreachable).toEqual([]);
  });

  it('solves the four-ETF example to about 50/20/15/15', () => {
    const plan = { targets: { usa: 50, europe: 20, apac: 15, em: 15 }, pinned: {} };
    const s = solveRegionWeights([world, exUs, em, small], plan);
    expect(sumOf(s.weights)).toBeCloseTo(1, 6);
    expect(s.targetSum).toBe(100);
    expect(s.weights.em).toBeCloseTo(0.15, 3);
    expect(s.achieved.usa).toBeCloseTo(0.5, 2);
    expect(s.achieved.europe).toBeCloseTo(0.2, 2);
    expect(s.achieved.apac).toBeCloseTo(0.15, 2);
    expect(s.achieved.em).toBeCloseTo(0.15, 3);
  });

  it('keeps a pinned weight and solves the rest around it', () => {
    const plan = { targets: { usa: 0.5, europe: 0.2, apac: 0.15, em: 0.15 }, pinned: { small: 0.1 } };
    const s = solveRegionWeights([world, exUs, em, small], plan);
    expect(s.weights.small).toBe(0.1);
    expect(s.fixed.small).toBe('pinned');
    expect(sumOf(s.weights)).toBeCloseTo(1, 6);
    expect(s.achieved.usa).toBeCloseTo(0.5, 2);
    expect(s.achieved.em).toBeCloseTo(0.15, 3);
  });

  it('gets as close as it can and names a region nothing supplies', () => {
    const plan = { targets: { usa: 0.5, europe: 0, apac: 0, em: 0.5 }, pinned: {} };
    const s = solveRegionWeights([world], plan);
    expect(s.weights.world).toBeCloseTo(1, 9);
    expect(s.unreachable).toEqual(['em']);
  });

  it('keeps unclassified and locked positions at their own targets', () => {
    const odd = pos({ id: 'odd', ticker: 'XYZ', targetWeight: 0.1 });
    const held = pos({ id: 'held', ticker: 'CSPX', targetWeight: 0.2, locked: true });
    const plan = { targets: { usa: 0.5, europe: 0, apac: 0, em: 0.5 }, pinned: {} };
    const s = solveRegionWeights([odd, held, sp500, em], plan);
    expect(s.weights.odd).toBe(0.1);
    expect(s.weights.held).toBe(0.2);
    expect(s.fixed).toEqual({ odd: 'unclassified', held: 'locked' });
    // Targets apply to the classified 90%: 45% USA (20 locked + 25), 45% EM.
    expect(s.weights.us).toBeCloseTo(0.25, 3);
    expect(s.weights.em).toBeCloseTo(0.45, 3);
    expect(s.achieved.usa).toBeCloseTo(0.5, 3);
  });

  it('splits look-alike ETFs in the proportion they already have', () => {
    const a = pos({ id: 'a', ticker: 'SWDA', targetWeight: 0.3 });
    const b = pos({ id: 'b', ticker: 'XDWD', targetWeight: 0.1 });
    const plan = { targets: { usa: 0.62, europe: 0.137, apac: 0.098, em: 0.145 }, pinned: {} };
    const s = solveRegionWeights([a, b, em], plan);
    expect(s.weights.a / s.weights.b).toBeCloseTo(3, 1);
  });

  it('never changes the positions it is given', () => {
    const positions = [world, em];
    const before = JSON.stringify(positions);
    const s = solveRegionWeights(positions, { targets: { usa: 1, europe: 0, apac: 0, em: 1 }, pinned: {} });
    const out = withRegionWeights(positions, s);
    expect(JSON.stringify(positions)).toBe(before);
    expect(out[1].targetWeight).toBe(s.weights.em);
  });
});
