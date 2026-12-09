import { forEachNameIdentifier } from './plan_code.ts';
import {
  lastPart,
  untypedSelect,
  type UntypedQuery,
  type UntypedSource,
  type UntypedStatementPlan,
} from './untyped_plan.ts';

/** What a statement plan can read of the columns of its inputs, whatever their schemas are. */
export interface StatementInputColumns {
  /** The column name of each identifier that an expression of the plan names. */
  readonly named: ReadonlySet<string>;
  /** The inputs whose every column a `*` of the plan reads. */
  readonly starred: ReadonlySet<string>;
}

/**
 * The columns that `plan` can read of its inputs. An input column that is
 * not in `named` and whose input is not in `starred` has no reader in the
 * plan: no expression names it, and no `*` projects it.
 */
export function statementInputColumns(plan: UntypedStatementPlan): StatementInputColumns {
  const named = new Set<string>();
  forEachNameIdentifier(plan.code, (identifier) => {
    named.add(lastPart(identifier));
  });
  const starred = new Set<string>();
  collectStarred(plan.query, starred);
  return { named, starred };
}

/** Adds the inputs that a `*` of `query` or of a query nested in its source reads. */
function collectStarred(query: UntypedQuery, starred: Set<string>): void {
  const { source } = untypedSelect(query);
  if (
    'rows' in query &&
    (query.rows.items === null || query.rows.items.some((item) => 'star' in item))
  ) {
    collectTables(source, starred);
  }
  collectNested(source, starred);
}

/** Adds the external tables that `source` reads without a query between. */
function collectTables(source: UntypedSource, tables: Set<string>): void {
  if ('external_table' in source) {
    tables.add(source.external_table.name);
  } else if ('join' in source) {
    collectTables(source.join.left, tables);
    collectTables(source.join.right, tables);
  }
}

function collectNested(source: UntypedSource, starred: Set<string>): void {
  if ('subquery' in source) {
    collectStarred(source.subquery.query, starred);
  } else if ('union_all' in source) {
    for (const arm of source.union_all.arms) {
      collectStarred(arm, starred);
    }
  } else if ('join' in source) {
    collectNested(source.join.left, starred);
    collectNested(source.join.right, starred);
  }
}
