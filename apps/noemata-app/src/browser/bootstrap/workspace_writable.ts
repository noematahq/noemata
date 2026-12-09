import type { AuthContextResponse } from '@noemata/specs/api/internal/auth/context.ts';

/**
 * Whether a layer of the user's working directory takes writes. The notebook
 * and editor panels persist files, so they are shown only then.
 */
export function isWorkspaceWritable(bootstrap: Pick<AuthContextResponse, 'file_layers'>): boolean {
  return bootstrap.file_layers.some((layer) => layer.writes !== null);
}
