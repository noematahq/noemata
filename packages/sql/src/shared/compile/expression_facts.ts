import type { AnalysisContext } from '../analysis_context.ts';
import type { InternedMark } from '../interned_mark.ts';
import type { QueryExpressionNode, QueryNode } from '../query_node.ts';
import { NodeContext } from '../node_context.ts';
import type { EntryReferences } from './reachability.ts';
import { entryReferencesOf } from './reachability.ts';
import { ownNames, walkLevel, type LevelRecords } from './references.ts';

/** Aggregate calls, windows, and filters at the query level. */
export interface ExpressionFacts {
  /** Whether the level evaluates an aggregate call outside a window, including in opaque text. */
  aggregate: boolean;
  /** Whether the level evaluates a window (`OVER`). */
  window: boolean;
  /**
   * The `PARTITION BY` expressions of each window at this level, one list per
   * window; an empty list for a window with no `PARTITION BY`. `undefined`
   * when the level has no window, or when a window's partition cannot be read
   * (a named window) — {@link window} tells the two apart.
   */
  windowPartitions: ReadonlyArray<readonly QueryExpressionNode[]> | undefined;
  /**
   * The filters of the level's aggregate calls, or `undefined` when one reads
   * every row (no filter), sits under a window, or is inside opaque text whose
   * filter cannot be seen.
   */
  filters: QueryExpressionNode[] | undefined;
}

/**
 * Walks the aggregate calls, windows, and filters of `root`'s level, read in
 * `environment`. An invocation reads as its prepared body, with each slot
 * read through its arguments; a partition key or filter read inside it is
 * held inside an invocation of each such template, so it reads the same slot
 * values.
 */
export function expressionFacts(
  root: QueryNode,
  context: AnalysisContext,
  environment: NodeContext = NodeContext.empty,
): ExpressionFacts {
  return walkLevel(root, context, environment, FACTS).facts;
}

/** The expression facts of a level and the names it references. */
export interface FactsAndNames {
  facts: ExpressionFacts;
  /** See `levelNames`: `undefined` when the level holds text the dialect cannot read. */
  names: ReadonlySet<string> | undefined;
  /** The names the level references as `WITH` entries are keyed (see `EntryReferences`). */
  entries: EntryReferences;
}

/**
 * Passes the window partitions and the filters of `facts` to `mark`. The
 * other facts are flags.
 */
export function markExpressionFacts(facts: ExpressionFacts, mark: InternedMark): void {
  if (facts.windowPartitions !== undefined) {
    for (const partition of facts.windowPartitions) {
      for (const expression of partition) {
        mark.node(expression);
      }
    }
  }
  if (facts.filters !== undefined) {
    for (const filter of facts.filters) {
      mark.node(filter);
    }
  }
}

/**
 * {@link expressionFacts} of `root`'s level with the names `levelNames` and
 * `entryReferences` return for it, from one walk of the level.
 */
export function factsAndNames(
  root: QueryNode,
  context: AnalysisContext,
  environment: NodeContext = NodeContext.empty,
): FactsAndNames {
  const { facts, references } = walkLevel(root, context, environment, FACTS_AND_NAMES);
  return {
    facts,
    names: ownNames(references),
    entries: entryReferencesOf(references, context),
  };
}

const FACTS: LevelRecords = { names: false, facts: true, from: true };

const FACTS_AND_NAMES: LevelRecords = { names: true, facts: true, from: true };
