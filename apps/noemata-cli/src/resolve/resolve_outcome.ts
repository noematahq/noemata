import type { DraftPathResolution, DraftUpdatePath } from '@noemata/cwd/deployment/draft_update';
import type { FileMutationResult } from '@noemata/cwd/file_layer';

/**
 * Returns the closing line of `noemata resolve`. The line reports how many
 * conflicts remain unresolved, and whether a version the user kept still
 * needs `noemata publish`. A conflict whose resolution failed counts as
 * unresolved.
 */
export function resolveOutcome(options: {
  /** The conflicts the command was asked to resolve. */
  conflicts: readonly DraftUpdatePath[];
  resolutions: readonly DraftPathResolution[];
  /** The result of each resolution, in the same order. */
  results: readonly FileMutationResult[];
}): string {
  const { conflicts, resolutions, results } = options;
  const succeeded = resolutions.filter((_, index) => 'success' in results[index]!);
  if (succeeded.length === 0) {
    return 'Nothing was resolved.';
  }
  const resolved = new Set(succeeded.map(({ path }) => path));
  const left = conflicts.filter(({ path }) => !resolved.has(path)).length;
  const publish = succeeded.some(({ take }) => take === 'ours')
    ? ' Run `noemata publish` to publish the versions you kept.'
    : '';
  return left > 0
    ? `${left} conflict(s) left unresolved.${publish}`
    : publish === ''
      ? "Resolved. Each path now has the deployment's version."
      : `Resolved.${publish}`;
}
