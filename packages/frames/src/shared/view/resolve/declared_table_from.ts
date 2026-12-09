import {
  isStructuredUnion,
  joinTargetEntries,
  mapStructuredQueryFroms,
  structuredQueryJoins,
} from '@noemata/sql/structured_query.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ViewLevelQuery, ViewTaggedQuery } from '@noemata/frames-schema/view/view_from.ts';
import { isViewTaggedQuery, withViewTaggedBody } from '@noemata/frames-schema/view/view_from.ts';
import { declaredTableLevel, type DeclaredTables } from '../model/declared_table.ts';
import type { PendingTableDialect } from '../model/pending_table.ts';
import {
  viewCTEDefinitionNames,
  viewLevelCTENames,
  withFromAlias,
  type ViewLevelFrom,
  type ViewSelectLevel,
} from './view_from.ts';

const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * `tagged` with each `from` slot that names one of `tables` replaced by the
 * level that selects the table's declared columns by name
 * (`declaredTableLevel`, which reads a pending table in the SQL of
 * `dialect`): the root, each join target, each union arm, and each
 * structured `with` CTE of every nested level. A name that reads a CTE is
 * kept: a CTE that a `with` clause of the level or of an enclosing level
 * defines, except in the definition of a CTE of that name, where the name
 * reads what it reads outside the clause (`viewCTEDefinitionNames`).
 *
 * A replaced `from` or join target without an `as` takes the table's name as
 * its alias, so a column that the level qualifies with the table's name still
 * resolves. A column qualified with the database as well (`db.table.column`)
 * does not resolve against the alias. A union arm has no alias. A level of
 * SQL text is kept as written: its tables are physical reads. Returns
 * `tagged` itself when no slot names a declared table.
 */
export function withDeclaredTables(
  tagged: ViewTaggedQuery,
  tables: DeclaredTables,
  dialect: PendingTableDialect,
): ViewTaggedQuery {
  return tables.size === 0 ? tagged : mapLevel(tagged, tables, dialect, NO_NAMES);
}

/**
 * {@link withDeclaredTables} for one level, where `bound` holds the names that
 * read a CTE where the level stands.
 */
function mapLevel(
  tagged: ViewTaggedQuery,
  tables: DeclaredTables,
  dialect: PendingTableDialect,
  bound: ReadonlySet<string>,
): ViewTaggedQuery {
  const { type: tag, value: level } = fromExternalVariant(tagged);
  if (typeof level === 'string') {
    return tagged;
  }
  const inner = viewLevelCTENames(level, bound);
  const declaredName = (from: ViewLevelFrom): string | undefined =>
    typeof from === 'string' && !inner.has(from) && tables.has(from) ? from : undefined;
  let changed = false;
  const { timerange, ...query } = level;
  const mapped = mapStructuredQueryFroms<ViewTaggedQuery, ViewTaggedQuery>(query, (from, cte) => {
    if (isViewTaggedQuery(from)) {
      const names = cte === undefined ? inner : viewCTEDefinitionNames(cte, inner, bound);
      const nested = mapLevel(from, tables, dialect, names);
      changed ||= nested !== from;
      return nested;
    }
    // A CTE definition is a level or SQL text, so a table name stands in the body of the level.
    const name = declaredName(from);
    if (name === undefined) {
      return from;
    }
    changed = true;
    return declaredTableLevel(tables.get(name)!, dialect);
  });
  if (!changed) {
    return tagged;
  }
  const body: ViewLevelQuery = {
    ...(isStructuredUnion(level) || isStructuredUnion(mapped)
      ? mapped
      : withTableAliases(level, mapped, declaredName)),
    ...(timerange !== undefined ? { timerange } : {}),
  };
  return withViewTaggedBody(tag, body);
}

/**
 * `mapped`, the select level `level` with its declared tables replaced, with
 * the name of each replaced table as the alias of its `from` or join target
 * when the slot states no `as`.
 */
function withTableAliases(
  level: ViewSelectLevel,
  mapped: ViewSelectLevel,
  declaredName: (from: ViewLevelFrom) => string | undefined,
): ViewSelectLevel {
  const own = declaredName(level.from);
  const aliased = own === undefined ? mapped : withFromAlias(mapped, own);
  const [join] = structuredQueryJoins(level);
  if (join === undefined) {
    return aliased;
  }
  const { tag } = join;
  const authored = joinTargetEntries(level[tag]!);
  const targets = joinTargetEntries(mapped[tag]!).map(({ target }, index) => {
    const name = declaredName(authored[index]!.target.from);
    return name === undefined || target.as !== undefined ? target : { ...target, as: name };
  });
  // The computed key rebuilds the join key of `tag`, which `mapped` holds.
  return {
    ...aliased,
    [tag]: Array.isArray(level[tag]) ? targets : targets[0],
  } as ViewSelectLevel;
}
