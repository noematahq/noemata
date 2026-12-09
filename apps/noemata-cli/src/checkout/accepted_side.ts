import * as clack from '@clack/prompts';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';

/**
 * The version to use for a conflict: the checkout's version (`ours`) or the
 * deployment's version (`theirs`).
 */
export type ConflictSide = 'ours' | 'theirs';

/**
 * Returns the side that one of two exclusive flags selects, or `null` when
 * neither flag is set. When both flags are set, it logs an error and throws
 * `GracefulExitError`.
 */
export function acceptedSide(flags: {
  ours: boolean | undefined;
  theirs: boolean | undefined;
}): ConflictSide | null {
  if (flags.ours === true && flags.theirs === true) {
    clack.log.error('Pass one side: ours or theirs, not both.');
    throw new GracefulExitError(1);
  }
  if (flags.ours === true) {
    return 'ours';
  }
  return flags.theirs === true ? 'theirs' : null;
}
