import { useMemo } from 'react';
import { ArrowRightLeft, Pin, PinOff, Scale, TriangleAlert, Wand2 } from 'lucide-react';
import type { CalcResult, Portfolio } from '../types';
import { formatPercent } from '../lib/format';
import {
  REGIONS,
  mixOf,
  regionMixFor,
  type RegionId,
  type RegionPlan,
  type RegionSolution,
} from '../lib/regions';
import { profileFor } from '../lib/exposure';
import { NumberField, Section } from './primitives';

const REGION_COLOR: Record<RegionId, string> = {
  usa: 'var(--series-1)',
  europe: 'var(--series-3)',
  apac: 'var(--series-4)',
  em: 'var(--series-2)',
};

/** A gap smaller than this is rounding, not something to point out. */
const GAP_NOTICE = 0.005;

/**
 * The By region tab: set a regional mix, and see the Sandbox position weights
 * that come closest to it. The weights feed the ordinary trade plan below; the
 * Sandbox's own targets only change through "Copy weights to Sandbox".
 */
export function RegionPlanner({
  portfolio,
  plan,
  onPlanChange,
  solution,
  result,
  onCopyToSandbox,
}: {
  portfolio: Portfolio;
  plan: RegionPlan;
  onPlanChange: (plan: RegionPlan) => void;
  solution: RegionSolution;
  /** The plan calculated with the solved weights. */
  result: CalcResult;
  onCopyToSandbox: () => void;
}) {
  const { positions } = portfolio;

  const now = useMemo(
    () => mixOf(positions, Object.fromEntries(result.positions.map((p) => [p.id, p.valueBase]))),
    [positions, result],
  );
  const after = useMemo(
    () => mixOf(positions, Object.fromEntries(result.positions.map((p) => [p.id, p.newValueBase]))),
    [positions, result],
  );
  const hasHoldings = now.classified > 0;
  const hasTrades = result.positions.some((p) => p.tradeShares !== 0);

  const targetSumPct = solution.targetSum * 100;
  const targetsOff = Math.abs(solution.targetSum - 1) > 1e-6 && solution.targetSum > 0;

  function setTarget(id: RegionId, pct: number) {
    onPlanChange({ ...plan, targets: { ...plan.targets, [id]: pct / 100 } });
  }

  function normaliseTargets() {
    onPlanChange({ ...plan, targets: { ...solution.targets } });
  }

  function useTodaysMix() {
    onPlanChange({ ...plan, targets: { ...now.mix } });
  }

  function togglePin(id: string) {
    const pinned = { ...plan.pinned };
    if (id in pinned) delete pinned[id];
    else pinned[id] = solution.weights[id] ?? 0;
    onPlanChange({ ...plan, pinned });
  }

  function setPin(id: string, pct: number) {
    onPlanChange({ ...plan, pinned: { ...plan.pinned, [id]: pct / 100 } });
  }

  const gaps = REGIONS.filter(
    (r) => Math.abs(solution.achieved[r.id] - solution.targets[r.id]) > GAP_NOTICE,
  );
  const unclassified = positions.filter((p) => solution.fixed[p.id] === 'unclassified');
  const overPinned = solution.fixedSum > 1 + 1e-6;

  return (
    <>
      <Section
        title="Regional targets"
        description="Set the mix of regions you want. The app works out Sandbox position weights that come as close as your products allow, and plans the trades for them below."
        actions={
          <button
            className="btn"
            onClick={useTodaysMix}
            disabled={!hasHoldings}
            title="Set the targets to the regional mix you hold today"
          >
            <Wand2 size={15} aria-hidden />
            Start from today&rsquo;s mix
          </button>
        }
      >
        <div className="scroll-x relative">
          <table className="w-full min-w-[40rem] border-collapse">
            <thead>
              <tr className="border-b border-[var(--border)]">
                <th className="th th-left">Region</th>
                <th className="th">Target</th>
                <th className="th" title="What your holdings give today">
                  Now
                </th>
                <th className="th" title="What the solved weights give, before rounding to whole shares">
                  Closest possible
                </th>
                <th className="th" title="What you would hold after the trades in the plan">
                  After plan
                </th>
                <th className="th th-left w-[30%] max-md:hidden">
                  <span className="sr-only">Comparison</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {REGIONS.map((r) => {
                const target = solution.targets[r.id];
                const gap = solution.achieved[r.id] - target;
                return (
                  <tr key={r.id} className="border-b border-[var(--border)]">
                    <td className="td td-left">
                      <span className="flex items-center gap-2">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ background: REGION_COLOR[r.id] }}
                          aria-hidden
                        />
                        <span className="min-w-0">
                          <span className="block font-medium">{r.label}</span>
                          <span className="block text-xs text-[var(--ink-3)]">{r.hint}</span>
                        </span>
                      </span>
                    </td>
                    <td className="td num">
                      <div className="ml-auto w-24">
                        <NumberField
                          value={round2((plan.targets[r.id] ?? 0) * 100)}
                          onChange={(v) => setTarget(r.id, v)}
                          suffix="%"
                          min={0}
                          max={100}
                          ariaLabel={`Target for ${r.label}`}
                        />
                      </div>
                    </td>
                    <td className="td num text-[var(--ink-2)]">
                      {hasHoldings ? formatPercent(now.mix[r.id], 1) : '—'}
                    </td>
                    <td
                      className="td num"
                      style={{ color: Math.abs(gap) > GAP_NOTICE ? 'var(--warning-ink)' : undefined }}
                    >
                      {formatPercent(solution.achieved[r.id], 1)}
                    </td>
                    <td className="td num font-semibold">
                      {after.classified > 0 ? formatPercent(after.mix[r.id], 1) : '—'}
                    </td>
                    <td className="td td-left max-md:hidden">
                      <CompareBar
                        now={hasHoldings ? now.mix[r.id] : null}
                        after={after.classified > 0 && hasTrades ? after.mix[r.id] : null}
                        target={target}
                        color={REGION_COLOR[r.id]}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="bg-[var(--surface-2)] font-semibold">
                <td className="td td-left">Total</td>
                <td
                  className="td num"
                  style={{ color: targetsOff ? 'var(--warning-ink)' : undefined }}
                >
                  {formatPercent(solution.targetSum, 1)}
                </td>
                <td className="td" colSpan={4} />
              </tr>
            </tfoot>
          </table>
        </div>

        <div className="space-y-2 px-4 py-3 sm:px-5">
          {targetsOff && (
            <Notice
              action={
                <button className="btn !py-1" onClick={normaliseTargets}>
                  <Scale size={14} aria-hidden />
                  Normalise to 100%
                </button>
              }
            >
              Your targets add up to {round2(targetSumPct)}%. They are scaled to 100% for the plan.
            </Notice>
          )}
          {solution.unreachable.length > 0 && (
            <Notice>
              None of your positions hold{' '}
              {joinNames(solution.unreachable.map((id) => REGIONS.find((r) => r.id === id)!.label))}
              . Add a product that does, in the Sandbox tab, to reach that target.
            </Notice>
          )}
          {gaps.length > 0 && solution.unreachable.length === 0 && (
            <Notice>
              Your products cannot hit every target exactly: the closest mix is{' '}
              {joinNames(
                gaps.map(
                  (r) =>
                    `${r.label} ${formatPercent(solution.achieved[r.id], 1)} (wanted ${formatPercent(solution.targets[r.id], 1)})`,
                ),
              )}
              . Unpinning positions or adding a regional ETF closes the gap.
            </Notice>
          )}
          {overPinned && (
            <Notice>
              Pinned, locked and unclassified positions already take{' '}
              {formatPercent(solution.fixedSum, 1)} of the portfolio, so nothing is left for the
              others. Lower or remove a pin.
            </Notice>
          )}
          {unclassified.length > 0 && (
            <p className="text-xs text-[var(--ink-3)]">
              {joinNames(unclassified.map((p) => p.ticker || p.name || 'Unnamed position'))}{' '}
              {unclassified.length === 1 ? 'has' : 'have'} no known index, so{' '}
              {unclassified.length === 1 ? 'it keeps its' : 'they keep their'} Sandbox target and
              the regional targets apply to the rest. Pick its index under <em>Exposure</em> in the
              Sandbox tab to include it.
            </p>
          )}
          {!targetsOff &&
            solution.unreachable.length === 0 &&
            gaps.length === 0 &&
            !overPinned &&
            unclassified.length === 0 && (
              <p className="text-xs text-[var(--ink-3)]">
                Your products can reach these targets. Region mixes are approximate index weights,
                good to about a percentage point.
              </p>
            )}
        </div>
      </Section>

      <Section
        title="Position weights"
        description="The weight each Sandbox position gets so the regions come out as set above. Pin a position to keep it at a weight you choose, e.g. a small-cap ETF held for its tilt rather than its region."
        actions={
          <button
            className="btn"
            onClick={onCopyToSandbox}
            disabled={positions.length === 0}
            title="Make these the target weights of the Sandbox tab"
          >
            <ArrowRightLeft size={15} aria-hidden />
            Copy weights to Sandbox
          </button>
        }
      >
        {positions.length === 0 ? (
          <p className="px-5 py-6 text-sm text-[var(--ink-3)]">
            The Sandbox has no positions yet. Add some in the Sandbox tab.
          </p>
        ) : (
          <div className="scroll-x relative">
            <table className="w-full min-w-[42rem] border-collapse">
              <thead>
                <tr className="border-b border-[var(--border)]">
                  <th className="th th-left">Position</th>
                  <th className="th th-left">Region mix</th>
                  <th className="th" title="The target weight set in the Sandbox tab">
                    Sandbox target
                  </th>
                  <th className="th">By region</th>
                  <th className="th">
                    <span className="sr-only">Pin</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {positions.map((p) => {
                  const mix = regionMixFor(p);
                  const profile = profileFor(p);
                  const reason = solution.fixed[p.id];
                  const pinned = reason === 'pinned';
                  const weight = solution.weights[p.id] ?? 0;
                  const changed = Math.abs(weight - p.targetWeight) > 0.0005;
                  return (
                    <tr key={p.id} className="border-b border-[var(--border)]">
                      <td className="td td-left">
                        <span className="block font-medium">{p.ticker || p.name || '—'}</span>
                        <span className="block max-w-[16rem] truncate text-xs text-[var(--ink-3)]">
                          {profile ? profile.label : 'Unclassified'}
                          {reason === 'locked' && ' · locked'}
                        </span>
                      </td>
                      <td className="td td-left">
                        {mix ? (
                          <MixBar mix={mix} />
                        ) : (
                          <span className="text-xs text-[var(--ink-3)]">keeps its target</span>
                        )}
                      </td>
                      <td className="td num text-[var(--ink-2)]">{formatPercent(p.targetWeight, 1)}</td>
                      <td className="td num font-semibold">
                        {pinned ? (
                          <div className="ml-auto w-24">
                            <NumberField
                              value={round2(weight * 100)}
                              onChange={(v) => setPin(p.id, v)}
                              suffix="%"
                              min={0}
                              max={100}
                              ariaLabel={`Pinned weight for ${p.ticker || p.name}`}
                            />
                          </div>
                        ) : (
                          <span style={{ color: changed ? 'var(--accent)' : undefined }}>
                            {formatPercent(weight, 1)}
                          </span>
                        )}
                      </td>
                      <td className="td num">
                        {mix && !p.locked && (
                          <button
                            className="btn !px-2 !py-1"
                            onClick={() => togglePin(p.id)}
                            aria-pressed={pinned}
                            title={pinned ? 'Let the solver choose this weight' : 'Keep this weight fixed'}
                            style={pinned ? { color: 'var(--accent)' } : undefined}
                          >
                            {pinned ? <PinOff size={14} aria-hidden /> : <Pin size={14} aria-hidden />}
                            <span className="max-sm:sr-only">{pinned ? 'Unpin' : 'Pin'}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              <tfoot>
                <tr className="bg-[var(--surface-2)] font-semibold">
                  <td className="td td-left" colSpan={2}>
                    Total
                  </td>
                  <td className="td num">
                    {formatPercent(positions.reduce((a, p) => a + p.targetWeight, 0), 1)}
                  </td>
                  <td className="td num">
                    {formatPercent(
                      Object.values(solution.weights).reduce((a, b) => a + b, 0),
                      1,
                    )}
                  </td>
                  <td className="td" />
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </Section>
    </>
  );
}

/** Today (faint), after the plan (solid) and the target (tick), on one track. */
function CompareBar({
  now,
  after,
  target,
  color,
}: {
  now: number | null;
  after: number | null;
  target: number;
  color: string;
}) {
  const pct = (x: number) => `${Math.min(100, Math.max(0, x * 100))}%`;
  return (
    <div className="relative h-4" aria-hidden>
      <div className="absolute inset-x-0 top-1.5 h-1 rounded-full bg-[var(--surface-3)]" />
      {now !== null && (
        <div
          className="absolute top-1 h-2 rounded-full opacity-35"
          style={{ width: pct(now), background: color }}
        />
      )}
      {after !== null && (
        <div
          className="absolute top-1.5 h-1 rounded-full"
          style={{ width: pct(after), background: color }}
        />
      )}
      <div
        className="absolute top-0 h-4 w-0.5 rounded-full bg-[var(--ink-1)]"
        style={{ left: `calc(${pct(target)} - 1px)` }}
      />
    </div>
  );
}

/** A position's region mix as one stacked bar, coloured like the region rows above. */
function MixBar({ mix }: { mix: Record<RegionId, number> }) {
  const parts = REGIONS.filter((r) => mix[r.id] > 0.0005);
  const label = parts.map((r) => `${r.label} ${formatPercent(mix[r.id], 0)}`).join(', ');
  return (
    <div className="flex items-center gap-2" title={label}>
      <div className="flex h-2 w-28 shrink-0 overflow-hidden rounded-full bg-[var(--surface-3)]" role="img" aria-label={label}>
        {parts.map((r) => (
          <div key={r.id} style={{ width: `${mix[r.id] * 100}%`, background: REGION_COLOR[r.id] }} />
        ))}
      </div>
      <span className="truncate text-xs text-[var(--ink-3)] max-lg:hidden">
        {parts
          .filter((r) => mix[r.id] >= 0.05)
          .map((r) => `${shortLabel(r.id)} ${formatPercent(mix[r.id], 0)}`)
          .join(' · ')}
      </span>
    </div>
  );
}

function Notice({ children, action }: { children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-[var(--r-md)] border px-3 py-2 text-sm"
      style={{
        background: 'var(--warning-soft)',
        borderColor: 'color-mix(in srgb, var(--warning) 45%, transparent)',
        color: 'var(--warning-ink)',
      }}
    >
      <TriangleAlert size={15} className="shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{children}</span>
      {action}
    </div>
  );
}

function shortLabel(id: RegionId): string {
  return { usa: 'USA', europe: 'Europe', apac: 'APAC', em: 'EM' }[id];
}

function joinNames(names: string[]): string {
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
