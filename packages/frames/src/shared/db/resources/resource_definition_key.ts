import { recordEventId } from '../../workflows/records/record_ids.ts';
import { parsedViewText } from '../../workflows/workflow_view_hash.ts';
import type { ResolvedResourceEntry } from './declared_resources.ts';
import type { ResolvedTableDeclaration } from './table_declaration.ts';

/**
 * Hashes the resolved resource entry and the host frame's view, including
 * documents the view reads. Any view change changes the key, even when the
 * resource installation does not read the changed part of the view.
 * `viewHash` is the hash of `workflowViewText` for the host view.
 */
export function resourceDefinitionKey(
  entry: ResolvedResourceEntry,
  viewHash: string | null,
): string {
  return recordEventId(resourceDefinition(entry, viewHash));
}

/**
 * The value that {@link resourceDefinitionKey} identifies, with the host view
 * as the parsed JSON of `viewText` (from `workflowViewText`) in place of its hash.
 */
export function normalizedResourceDefinition(
  entry: ResolvedResourceEntry,
  viewText: string | null,
): unknown {
  return resourceDefinition(entry, parsedViewText(viewText));
}

function resourceDefinition(entry: ResolvedResourceEntry, view: unknown) {
  return {
    resource: entry.resource,
    table: entry.table,
    enabled: entry.enabled,
    async: entry.async,
    view,
  };
}

/** Hashes a `table` entry: its name, whether it is enabled, and its evaluated fields. */
export function tableDefinitionKey(declaration: ResolvedTableDeclaration): string {
  return recordEventId(normalizedTableDefinition(declaration));
}

/** The value that {@link tableDefinitionKey} identifies. */
export function normalizedTableDefinition(declaration: ResolvedTableDeclaration): unknown {
  return { name: declaration.name, enabled: declaration.enabled, table: declaration.table };
}
