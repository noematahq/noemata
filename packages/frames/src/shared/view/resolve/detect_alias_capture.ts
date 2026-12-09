import type { ViewNode } from '../model/view_node.ts';

/**
 * A static sibling-CTE capture hazard in a view: {@link renamingAlias} reads
 * the physical table {@link physicalTable}, and {@link physicalTable} is also
 * a sibling table of the same view that emits its own CTE (it carries an
 * authored `where` or defines scalars).
 *
 * ClickHouse resolves a top-level `WITH <name> AS (…)` inside sibling CTE bodies
 * (only a CTE's own name self-resolves to the physical relation), so the sibling
 * `physicalTable` CTE would capture `renamingAlias`'s `FROM physicalTable` —
 * re-applying that sibling's filter and projection on top of the ones the
 * derivation already folded in. A single query that reads both is refused at
 * compile time (`AliasCapturesPhysicalTableError`); the two aliases read from
 * separate queries/blocks are always fine. This is the static, query-independent
 * shape of that hazard — knowable from the view's tables alone.
 */
export interface AliasCaptureHazard {
  /** The renaming alias whose CTE body would be captured. */
  renamingAlias: string;
  /** The physical table it reads — also the name of the scoped sibling alias. */
  physicalTable: string;
}

/**
 * Find every {@link AliasCaptureHazard} among a view's tables. The tables
 * include every imported one, so a pair whose two sides arrive from different
 * sources — one imported, one local — is a single two-entry collision here and
 * is detected like any other.
 *
 * A sibling is excluded when it emits no CTE. A bare alias over an undeclared
 * table is a no-op, so `renamingAlias` reads the physical relation directly.
 * A bare alias over a declared table emits a CTE that selects the declared
 * columns and remains a capture hazard. Detection considers authored filters
 * and scalars. Route parameters are applied later during instantiation; the
 * compile-time guard still rejects a query that reads both aliases.
 */
export function detectAliasCaptureHazards(view: ViewNode): AliasCaptureHazard[] {
  const hazards: AliasCaptureHazard[] = [];
  for (const [alias, table] of view.relations) {
    const physicalTable = table.table;
    if (physicalTable === alias) {
      // Not a renaming alias — a CTE's own name resolves to its physical relation.
      continue;
    }
    if (table.relation !== undefined) {
      // The table reads its query level; its table name stands in for no `FROM`.
      continue;
    }
    const sibling = view.relations.get(physicalTable);
    if (sibling === undefined) {
      // The physical table is not itself a sibling alias — no CTE to capture it.
      continue;
    }
    if (
      sibling.where.length === 0 &&
      sibling.scalars.size === 0 &&
      sibling.declaredColumns === undefined
    ) {
      // The sibling emits no CTE (a no-op `SELECT *` that drops) — nothing captures.
      continue;
    }
    hazards.push({ renamingAlias: alias, physicalTable });
  }
  return hazards;
}
