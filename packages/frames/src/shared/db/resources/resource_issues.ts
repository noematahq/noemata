import type { DocumentIssue } from '../../store/frame_store_errors.ts';

/** The kinds of issue that a resources file entry can have. */
export type ResourceIssueKind =
  | 'resource_duplicate'
  | 'resource_table'
  | 'resource_reference'
  | 'resource_expression'
  | 'resource_declaration'
  | 'resource_template'
  | 'resource_unsupported';

/** Returns an issue of the resources file entry `resource` at `pointer`. */
export function resourceIssue(
  kind: ResourceIssueKind,
  resource: string,
  pointer: string,
  reason: string,
): DocumentIssue {
  const detail =
    kind === 'resource_unsupported' ? `cannot be installed on this database: ${reason}` : reason;
  return { kind, pointer, message: `Resource "${resource}": ${detail}` };
}
