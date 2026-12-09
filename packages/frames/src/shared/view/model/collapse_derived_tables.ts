import { optionalExpressionsEqual } from './expressions_equal.ts';
import type { ParameterizedViewNode } from './parameterized_view_node.ts';

/** The aliases `alias` derives from; see {@link ParameterizedViewNode.ancestors}. */
function ancestorsOf(view: ParameterizedViewNode, alias: string): readonly string[] {
  return view.ancestors.get(alias) ?? [];
}

/**
 * Drop every alias that has an **ancestor** in `tables`, keeping the shallowest
 * of each chain — for lookups whose answer only grows going *up* it: distinct
 * **values** (a derived table's rows are a subset of its parent's) and a
 * **column intersection** (its columns are a superset, so the intersection is
 * just the parent). One `SELECT DISTINCT` over `logs` instead of one per
 * descendant, on every keystroke of a frame search.
 *
 * An ancestor bucketing on a different `timestamp` is skipped: a value lookup
 * bounds its scan by that column, so substituting would select a different
 * window. Filter to the tables that can answer the lookup *first* — an ancestor
 * that doesn't carry the field is no stand-in for a descendant that does.
 */
export function collapseToAncestors(
  view: ParameterizedViewNode,
  tables: readonly string[],
): string[] {
  return collapse(view, tables, (ancestor, descendant) => {
    return optionalExpressionsEqual(
      view.relations.get(ancestor)?.timestamp,
      view.relations.get(descendant)?.timestamp,
    );
  });
}

/**
 * Drop every alias that has a **descendant** in `tables`, keeping the deepest of
 * each chain — the mirror of {@link collapseToAncestors}, for a **column
 * union**. A derived table exposes its parent's columns plus its own scalars, so
 * describing `api_requests` already covers every name `events` and `logs`
 * expose. Rows narrow downward while columns widen downward, which is why the
 * two fan-outs collapse in opposite directions; the timestamp has no bearing on
 * a `DESCRIBE`, so unlike the ancestor direction it imposes no condition.
 */
export function collapseToDescendants(
  view: ParameterizedViewNode,
  tables: readonly string[],
): string[] {
  const covered = new Set<string>();
  const present = new Set(tables);
  for (const alias of present) {
    for (const ancestor of ancestorsOf(view, alias)) {
      if (present.has(ancestor)) {
        covered.add(ancestor);
      }
    }
  }
  return tables.filter((alias) => !covered.has(alias));
}

/**
 * Keep only the aliases no *absorbing* ancestor of theirs is also present.
 * `absorbs` adds the direction-specific condition on top of the proved lineage.
 */
function collapse(
  view: ParameterizedViewNode,
  tables: readonly string[],
  absorbs: (ancestor: string, descendant: string) => boolean,
): string[] {
  if (tables.length < 2) {
    return [...tables];
  }
  const present = new Set(tables);
  return tables.filter(
    (alias) =>
      !ancestorsOf(view, alias).some(
        (ancestor) => present.has(ancestor) && absorbs(ancestor, alias),
      ),
  );
}
