import { detectAliasCaptureHazards } from '../view/resolve/detect_alias_capture.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import type { DocumentIssue } from './frame_store_errors.ts';

/** Doc section covering the "two aliases over one physical table" rule. */
const VIEWS_DOC = '@frames/@noemata/docs/frames/views.md';

/**
 * Author-time warnings for a view's tables. Today this is the
 * sibling-CTE capture hazard: a renaming alias whose physical table is *also* a
 * scoped sibling alias. It is a **warning**, not an error — the pattern is legal
 * as long as no single query reads both aliases (the `@otel_collector` host view
 * uses it deliberately) — so it never gates validation; it just points the author
 * at the rule before a specific block's query trips
 * `AliasCapturesPhysicalTableError` deep in a render.
 *
 * `localAliases` are the frame's own `view.tables` keys. The hazard is reported
 * only when at least one side of the pair is declared locally: a frame that
 * assembles the pair (both sides local, or a local renaming alias over an
 * imported scoped sibling — and vice versa) owns the fix, whereas a frame that
 * merely imports a view already containing the whole pair would double-report a
 * hazard the imported frame already flags on its own row.
 */
export function validateViewTables(
  view: ViewNode,
  localAliases: ReadonlySet<string>,
): DocumentIssue[] {
  const issues: DocumentIssue[] = [];
  for (const { renamingAlias, physicalTable } of detectAliasCaptureHazards(view)) {
    const aliasLocal = localAliases.has(renamingAlias);
    const tableLocal = localAliases.has(physicalTable);
    if (!aliasLocal && !tableLocal) {
      // The whole pair arrives through imports — the frame that declares it warns.
      continue;
    }
    // Point at whichever side this frame declares (the actionable one).
    const pointer = aliasLocal ? `/view/tables/${renamingAlias}` : `/view/tables/${physicalTable}`;
    issues.push({
      kind: 'view_alias_captures_physical_table',
      pointer,
      message:
        `Alias "${renamingAlias}" reads the physical table "${physicalTable}", which is itself ` +
        `a scoped view alias here, so "${renamingAlias}" DERIVES from it and already carries ` +
        `its filter and scalars. A single query that reads both is refused at compile time ` +
        `(AliasCapturesPhysicalTableError): ClickHouse resolves the "${physicalTable}" CTE ` +
        `inside "${renamingAlias}"'s FROM, applying that filter and projection a second time. ` +
        `Different panels reading different aliases are fine — a nested subquery still counts ` +
        `as one query. Give "${physicalTable}" a semantic alias name distinct from the physical ` +
        `table to remove the hazard. See ${VIEWS_DOC} ("Derived tables").`,
    });
  }
  return issues;
}
