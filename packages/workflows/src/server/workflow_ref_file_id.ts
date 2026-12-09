import { hashFileContents } from '@noemata/cwd/file_system';

/** Stable hash component of a scheduled run ID, derived from its configured workflow reference. */
export function workflowRefFileId(ref: string): string {
  return hashFileContents({ string: ref }).slice(0, 16);
}
