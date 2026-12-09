import type { QueryTableExpression } from '@noemata/sql/structured_query.ts';
import { isStructuredUnion, structuredQueryJoins } from '@noemata/sql/structured_query.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type {
  ViewLevelBody,
  ViewLevelQuery,
  ViewLevelTag,
  ViewTaggedQuery,
} from '@noemata/frames-schema/view/view_from.ts';
import { isViewTaggedQuery, withViewTaggedBody } from '@noemata/frames-schema/view/view_from.ts';

/** A `from` slot inside a level: a table name, a table function call, or a nested level. */
export type ViewLevelFrom = QueryTableExpression | ViewTaggedQuery;

/** The select level of {@link ViewLevelQuery}, which has a `from` and may join. */
export type ViewSelectLevel = Extract<ViewLevelQuery, { from: unknown }>;

/** One select level on the chain from a tagged `from` down to its root. */
interface ViewFromLevel {
  tag: ViewLevelTag;
  level: ViewSelectLevel;
}

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * The chain of select levels from `tagged` down to its root `from`, and that
 * root: a table name or a table function call. The root is `undefined` when a
 * level of SQL text or a union level ends the chain, and when the root names
 * a CTE that a `with` of a level of the chain defines. A union level has no
 * single root.
 */
function viewFromChain(tagged: ViewTaggedQuery): {
  levels: ViewFromLevel[];
  root: QueryTableExpression | undefined;
} {
  const levels: ViewFromLevel[] = [];
  let next: ViewTaggedQuery | undefined = tagged;
  let root: QueryTableExpression | undefined;
  let bound = NO_NAMES;
  while (next !== undefined) {
    const variant: { type: ViewLevelTag; value: ViewLevelBody } = fromExternalVariant(next);
    if (typeof variant.value === 'string' || isStructuredUnion(variant.value)) {
      return { levels, root: undefined };
    }
    levels.push({ tag: variant.type, level: variant.value });
    bound = viewLevelCTENames(variant.value, bound);
    const { from } = variant.value;
    if (isViewTaggedQuery(from)) {
      next = from;
    } else {
      next = undefined;
      root = typeof from === 'string' && bound.has(from) ? undefined : from;
    }
  }
  return { levels, root };
}

/** The table a tagged `from` reads at its root, when the root names one. */
export function viewFromRootTable(tagged: ViewTaggedQuery): string | undefined {
  const { root } = viewFromChain(tagged);
  return typeof root === 'string' ? root : undefined;
}

/**
 * Whether the root's rows reach the result with their columns intact: no level
 * down to the root is SQL text or has a `select` or `group_by`.
 */
export function viewFromKeepsRootRows(tagged: ViewTaggedQuery): boolean {
  const { levels, root } = viewFromChain(tagged);
  return (
    root !== undefined &&
    levels.every(({ level }) => level.select === undefined && level.group_by === undefined)
  );
}

/** `tagged` with its root `from` replaced by `root`; a chain ending in SQL text is returned unchanged. */
export function withViewFromRoot(tagged: ViewTaggedQuery, root: ViewLevelFrom): ViewTaggedQuery {
  return withRootLevel(tagged, (level) => ({ ...level, from: root }));
}

/**
 * {@link withViewFromRoot}, where the level that held the root also takes
 * `alias` as the alias of its `from` ({@link withFromAlias}).
 */
export function withAliasedViewFromRoot(
  tagged: ViewTaggedQuery,
  root: ViewLevelFrom,
  alias: string,
): ViewTaggedQuery {
  return withRootLevel(tagged, (level) => withFromAlias({ ...level, from: root }, alias));
}

/**
 * `level` with `alias` as the alias of its `from`, so a column that the level
 * qualifies with `alias` resolves. A level that states an `as` is returned
 * unchanged.
 */
export function withFromAlias(level: ViewSelectLevel, alias: string): ViewSelectLevel {
  return level.as === undefined ? { ...level, as: alias } : level;
}

/**
 * `tagged` with the level that holds its root `from` replaced by `map` of
 * that level; a chain ending in SQL text is returned unchanged.
 */
function withRootLevel(
  tagged: ViewTaggedQuery,
  map: (level: ViewSelectLevel) => ViewSelectLevel,
): ViewTaggedQuery {
  const { levels } = viewFromChain(tagged);
  const last = levels.at(-1);
  if (last === undefined) {
    return tagged;
  }
  let rebuilt = withViewTaggedBody(last.tag, map(last.level));
  for (const { tag, level } of levels.slice(0, -1).toReversed()) {
    rebuilt = withViewTaggedBody(tag, { ...level, from: rebuilt });
  }
  return rebuilt;
}

/**
 * The names that read a CTE in the body of `level`: its `from`, its join
 * targets, and its union arms. The names are `bound`, the names that read a
 * CTE where the level stands, and the names of the CTEs of the level's
 * `with`. A `with` scalar binds no table name.
 */
export function viewLevelCTENames(
  level: ViewLevelQuery,
  bound: ReadonlySet<string>,
): ReadonlySet<string> {
  const names = Object.entries(level.with ?? {}).flatMap(([name, entry]) =>
    'cte' in entry ? [name] : [],
  );
  return names.length === 0 ? bound : new Set([...bound, ...names]);
}

/**
 * The names that read a CTE in the definition of the CTE `cte` of a level.
 * `inner` holds the {@link viewLevelCTENames} of the level, and `bound` the
 * names that read a CTE where the level stands.
 *
 * ClickHouse resolves a name in a CTE definition to every other CTE of the
 * same `WITH` clause, written before or after the definition. Inside its own
 * definition, the name of a CTE reads what the name reads where the level
 * stands: a CTE of an enclosing level, or else a table.
 *
 * ClickHouse also resolves the name of a CTE that way inside the other CTEs
 * that its definition reads. For two CTEs of one clause that read each other,
 * this function returns the name of each in the definition of the other.
 */
export function viewCTEDefinitionNames(
  cte: string,
  inner: ReadonlySet<string>,
  bound: ReadonlySet<string>,
): ReadonlySet<string> {
  if (bound.has(cte)) {
    return inner;
  }
  const names = new Set(inner);
  names.delete(cte);
  return names;
}

/**
 * The table names a tagged `from` reads outside its root: the `from` text of
 * every join target and of every level nested in one, of every `with` CTE,
 * and of every union arm, recursively. A union level has no root, so every
 * table its arms read counts. A name that reads a CTE is no table name
 * ({@link viewLevelCTENames}, {@link viewCTEDefinitionNames}).
 */
export function viewFromJoinedTables(tagged: ViewTaggedQuery): string[] {
  const names: string[] = [];
  const visit = (from: ViewLevelFrom, root: boolean, bound: ReadonlySet<string>): void => {
    if (!isViewTaggedQuery(from)) {
      if (!root && typeof from === 'string' && !bound.has(from)) {
        names.push(from);
      }
      return;
    }
    const { value: level } = fromExternalVariant(from);
    if (typeof level === 'string') {
      return;
    }
    const inner = viewLevelCTENames(level, bound);
    if (isStructuredUnion(level)) {
      for (const arm of level.union_all) {
        visit(arm, false, inner);
      }
    } else {
      visit(level.from, root, inner);
      for (const { target } of structuredQueryJoins(level)) {
        visit(target.from, false, inner);
      }
    }
    for (const [name, entry] of Object.entries(level.with ?? {})) {
      // A CTE of SQL text names physical tables, which are not listed.
      if ('cte' in entry && isViewTaggedQuery(entry.cte)) {
        visit(entry.cte, false, viewCTEDefinitionNames(name, inner, bound));
      }
    }
  };
  visit(tagged, true, NO_NAMES);
  return names;
}
