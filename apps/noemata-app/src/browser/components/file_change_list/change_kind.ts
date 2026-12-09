/** Whether a change adds, modifies, or deletes a file. */
export type ChangeKind = 'added' | 'modified' | 'deleted';

/** The colour palette of each kind of change. */
export const CHANGE_KIND_PALETTE: Record<ChangeKind, string> = {
  added: 'green',
  modified: 'blue',
  deleted: 'red',
};
