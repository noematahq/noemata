import { NodeRead } from '@noemata/sql/node_read.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { bareColumnName } from './bare_column_name.ts';

const NO_SOURCES: ReadonlyMap<string, string> = new Map();

/**
 * The result columns of the statement `node` that rename a column, each with
 * the name of the column it renames. A column renames a column when the root
 * level selects a bare column name under an alias, such as `DurationP95 AS
 * Latency`, or selects a bare name that a `FROM` subquery selects that way.
 * A column that a subquery computes, such as `DurationP95 / 1000 AS
 * DurationP95`, renames no column. A template invocation is read through its
 * prepared body and its slot values.
 */
export function resultColumnSources(node: QueryNode): ReadonlyMap<string, string> {
  let renamed: Map<string, string> | undefined;
  for (const [output, source] of levelSources(NodeRead.of(node))) {
    if (source !== null) {
      (renamed ??= new Map()).set(output, source);
    }
  }
  return renamed ?? NO_SOURCES;
}

/**
 * The output columns of the level `level` that differ from a column of the
 * same name in its `FROM` source: a renamed column maps to the column it
 * renames, and a computed column maps to `null`. Columns without an entry
 * pass through unchanged.
 */
function levelSources(level: NodeRead): ReadonlyMap<string, string | null> {
  if (!level.is('select')) {
    return NO_SOURCES;
  }
  const from = level.optional('from');
  const inner = from === undefined ? NO_SOURCES : levelSources(from);
  let sources: Map<string, string | null> | undefined;
  for (const item of level.list('items')) {
    if (item.is('select_star')) {
      for (const [output, source] of inner) {
        (sources ??= new Map()).set(output, source);
      }
      continue;
    }
    const alias = item.is('aliased_select_item') ? item.field('alias').node.body : undefined;
    const selected = item.is('aliased_select_item') ? item.field('item') : item;
    if (!selected.is('select_item')) {
      continue;
    }
    const name = bareColumnName(selected.field('expression'));
    if (name === undefined) {
      // A computed column under an alias stops provenance at this level.
      if (alias !== undefined) {
        (sources ??= new Map()).set(alias, null);
      }
      continue;
    }
    const output = alias ?? name;
    const source = inner.has(name) ? inner.get(name)! : name;
    if (source !== output) {
      (sources ??= new Map()).set(output, source);
    }
  }
  return sources ?? NO_SOURCES;
}
