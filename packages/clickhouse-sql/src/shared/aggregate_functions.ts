import { AGGREGATE_FUNCTIONS } from '../../artifacts/aggregate_functions.ts';

/**
 * Classification of aggregate functions and their combinators, from the
 * generated list of aggregate names. The module imports no other catalogue,
 * so the in-memory engine and the fragment encoder load only these names.
 *
 * @module
 */

const AGGREGATES = new Set(AGGREGATE_FUNCTIONS);
const AGGREGATES_LOWER = new Set(AGGREGATE_FUNCTIONS.map((name) => name.toLowerCase()));

/**
 * Aggregate combinator suffixes, longest first so `MergeState` is stripped
 * before `State` and `ArgMax` before `Max` would be.
 */
const COMBINATORS = [
  'MergeState',
  'SimpleState',
  'OrDefault',
  'OrNull',
  'Resample',
  'ForEach',
  'Distinct',
  'ArgMin',
  'ArgMax',
  'Array',
  'State',
  'Merge',
  'Map',
  'If',
] as const;

export type AggregateCombinator = (typeof COMBINATORS)[number];

/**
 * Returns whether `name` matches a generated aggregate name or combinator,
 * ignoring case.
 */
export function isAggregateFunction(name: string): boolean {
  let current = name;
  for (;;) {
    if (AGGREGATES.has(current) || AGGREGATES_LOWER.has(current.toLowerCase())) {
      return true;
    }
    const stripped = stripCombinator(current);
    if (stripped === current) {
      return false;
    }
    current = stripped;
  }
}

/**
 * Whether a call of `name` aggregates: a call with `DISTINCT` or a `FILTER`
 * clause, and a call of an aggregate function.
 */
export function isAggregateCall(name: string, distinct: boolean, filtered: boolean): boolean {
  return distinct || filtered || isAggregateFunction(name);
}

/** Returns the aggregate name before a trailing combinator, or `undefined`. */
export function peelCombinator(name: string, combinator: AggregateCombinator): string | undefined {
  if (name.length <= combinator.length || !name.endsWith(combinator)) {
    return undefined;
  }
  const inner = name.slice(0, -combinator.length);
  return isAggregateFunction(inner) ? inner : undefined;
}

/** `name` with one trailing combinator removed, or `name` itself. */
function stripCombinator(name: string): string {
  for (const combinator of COMBINATORS) {
    if (name.length > combinator.length && name.endsWith(combinator)) {
      return name.slice(0, -combinator.length);
    }
  }
  return name;
}
