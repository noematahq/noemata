import type { RollupEdges, RollupRefusal } from '@noemata/db/resources/resource_use.ts';
import type { TimeInterval } from '@noemata/std/timerange/timerange_types.ts';
import type { RollupWindow, RouteCandidate } from './rollup_eligibility.ts';
import {
  durationLabel,
  edgeIndex,
  edgeReason,
  edgesOfIndex,
  ELIGIBLE,
  eligibilityReason,
  eligibilityRefusalCode,
  rollupEligibility,
  RollupRouteBounds,
} from './rollup_eligibility.ts';

/**
 * The route of a level as a number: {@link RAW_ROUTE}, or the candidate
 * index and the edge shape of a rollup read ({@link rollupRouteKey}). Two
 * executions with equal keys read one node structure.
 */
export type RollupRouteKey = number;

/** The route key of a level that reads the declared table. */
export const RAW_ROUTE: RollupRouteKey = -1;

const EDGE_SHAPES = 4;

/** The route key of a read of the candidate at `index` with raw rows for the window ends `edges`. */
export function rollupRouteKey(index: number, edges: RollupEdges): RollupRouteKey {
  return index * EDGE_SHAPES + EDGE_INDEX[edges];
}

const EDGE_INDEX: Readonly<Record<RollupEdges, number>> = { none: 0, start: 1, end: 2, both: 3 };

/** The route of a level: the declared table, or a candidate rollup. */
export type RollupRoute = { raw: Record<string, never> } | { rollup: RoutedRollup };

/** A route that reads the candidate at `index`. */
export interface RoutedRollup {
  /** The index of the rollup in the candidates of the choice. */
  readonly index: number;
  readonly edges: RollupEdges;
  /** The level's window. */
  readonly window: RollupWindow;
  /** The whole buckets inside the window, which the rollup holds. */
  readonly covered: RollupWindow;
}

/** The route of `key`, read from `bounds` for a rollup route. */
function rollupRouteOf(key: RollupRouteKey, bounds: RollupRouteBounds): RollupRoute {
  if (key === RAW_ROUTE) {
    return { raw: {} };
  }
  return {
    rollup: {
      index: Math.floor(key / EDGE_SHAPES),
      edges: edgesOfIndex(key % EDGE_SHAPES),
      window: { start: bounds.windowStart, end: bounds.windowEnd },
      covered: { start: bounds.coveredStart, end: bounds.coveredEnd },
    },
  };
}

/**
 * Chooses the route of a level with `window` and bucket `interval` at
 * `nowMs` among `candidates`, the rollup variants that match the level by
 * structure. A candidate is eligible under {@link rollupEligibility}. Reads
 * without raw edges come before reads with raw edges, then the coarsest grain
 * wins, then the first candidate. Writes the window and the chosen whole
 * buckets into `bounds`, and the window as both for {@link RAW_ROUTE}.
 *
 * It allocates nothing, so a prepared statement can call it on every
 * execution: the statement's route still holds when the key equals the key
 * of the route it prepared, and `bounds` then holds the values of the bound
 * placeholders (`rollupBoundValue`).
 */
export function chooseRollupRoute(
  candidates: readonly RouteCandidate[],
  window: RollupWindow | null,
  interval: TimeInterval | null,
  nowMs: number,
  bounds: RollupRouteBounds,
): RollupRouteKey {
  let chosen = RAW_ROUTE;
  let chosenEdges = 0;
  let chosenGrainMs = 0;
  let coveredStart = 0;
  let coveredEnd = 0;
  for (let index = 0; index < candidates.length; index++) {
    const candidate = candidates[index]!;
    if (rollupEligibility(candidate, window, interval, nowMs, bounds) !== ELIGIBLE) {
      continue;
    }
    const edges = edgeIndex(bounds);
    const better =
      chosen === RAW_ROUTE ||
      (chosenEdges !== 0 && edges === 0) ||
      ((chosenEdges === 0) === (edges === 0) && candidate.grainMs > chosenGrainMs);
    if (better) {
      chosen = index;
      chosenEdges = edges;
      chosenGrainMs = candidate.grainMs;
      coveredStart = bounds.coveredStart;
      coveredEnd = bounds.coveredEnd;
    }
  }
  if (window !== null) {
    bounds.windowStart = window.start;
    bounds.windowEnd = window.end;
  }
  if (chosen === RAW_ROUTE) {
    bounds.coveredStart = bounds.windowStart;
    bounds.coveredEnd = bounds.windowEnd;
    return RAW_ROUTE;
  }
  bounds.coveredStart = coveredStart;
  bounds.coveredEnd = coveredEnd;
  return chosen * EDGE_SHAPES + chosenEdges;
}

/** A candidate that a route choice did not choose, by its index in the candidates. */
export interface SkippedCandidate extends RollupRefusal {
  readonly index: number;
}

/**
 * The route choice of a level (see {@link chooseRollupRoute}) with the
 * inputs that explain it: {@link skipped} builds the refusal of each
 * candidate that was not chosen when a caller asks for it.
 */
export class RollupDecision {
  readonly key: RollupRouteKey;
  readonly route: RollupRoute;
  readonly #candidates: readonly RouteCandidate[];
  readonly #window: RollupWindow | null;
  readonly #interval: TimeInterval | null;
  readonly #nowMs: number;

  private constructor(
    key: RollupRouteKey,
    route: RollupRoute,
    candidates: readonly RouteCandidate[],
    window: RollupWindow | null,
    interval: TimeInterval | null,
    nowMs: number,
  ) {
    this.key = key;
    this.route = route;
    this.#candidates = candidates;
    this.#window = window;
    this.#interval = interval;
    this.#nowMs = nowMs;
  }

  /** The route choice of {@link chooseRollupRoute} with the same arguments. */
  static decide(
    candidates: readonly RouteCandidate[],
    window: RollupWindow | null,
    interval: TimeInterval | null,
    nowMs: number,
  ): RollupDecision {
    const bounds = new RollupRouteBounds();
    const key = chooseRollupRoute(candidates, window, interval, nowMs, bounds);
    return new RollupDecision(key, rollupRouteOf(key, bounds), candidates, window, interval, nowMs);
  }

  /**
   * The refusal of each candidate that the choice did not choose, in
   * candidate order: the eligibility refusal of an ineligible candidate;
   * `raw_edges` for an eligible candidate with raw edges when the chosen one
   * has none; and `coarser` for every other eligible candidate.
   */
  skipped(): SkippedCandidate[] {
    const candidates = this.#candidates;
    const window = this.#window;
    const interval = this.#interval;
    const nowMs = this.#nowMs;
    const chosen = 'rollup' in this.route ? this.route.rollup : undefined;
    const bounds = new RollupRouteBounds();
    const skipped: SkippedCandidate[] = [];
    for (const [index, candidate] of candidates.entries()) {
      if (index === chosen?.index) {
        continue;
      }
      const code = rollupEligibility(candidate, window, interval, nowMs, bounds);
      if (code !== ELIGIBLE) {
        skipped.push({
          index,
          code: eligibilityRefusalCode(code),
          reason: eligibilityReason(code, candidate, window, interval, nowMs),
        });
        continue;
      }
      // An eligible candidate that was not chosen implies a chosen one.
      const winner = candidates[chosen!.index]!;
      if (edgeIndex(bounds) !== 0 && chosen!.edges === 'none') {
        skipped.push({
          index,
          code: 'raw_edges',
          reason:
            `${edgeReason(bounds, candidate.grainMs)}; ` +
            `rollup ${winner.name} answers without raw edges`,
        });
        continue;
      }
      skipped.push({
        index,
        code: 'coarser',
        reason: `rollup ${winner.name} answers the level at a grain of ${durationLabel(winner.grainMs)}`,
      });
    }
    return skipped;
  }
}
