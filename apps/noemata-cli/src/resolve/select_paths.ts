import type {
  DraftUpdateConflict,
  DraftUpdatePath,
  DraftUpdatePlan,
} from '@noemata/cwd/deployment/draft_update';
import { createPathMatcher } from '@noemata/cwd/file_system';

/** The paths of a planned update that the arguments of `noemata resolve` select. */
export interface SelectedPaths {
  conflicts: readonly DraftUpdateConflict[];
  /**
   * The selected local changes that are not conflicts. It is empty when there
   * are no path arguments.
   */
  changes: readonly DraftUpdatePath[];
  /** The arguments that match no conflict and no local change. */
  unmatched: readonly string[];
}

/**
 * Selects conflicts and local changes by path arguments. Each argument is an
 * exact path or a glob pattern. Without arguments, it selects every conflict
 * and no local change. Throws `PathPatternError` for a pattern the file store
 * cannot match.
 */
export function selectPaths(plan: DraftUpdatePlan, patterns: readonly string[]): SelectedPaths {
  if (patterns.length === 0) {
    return { conflicts: plan.conflicts, changes: [], unmatched: [] };
  }
  const selectors = patterns.map((pattern) => ({
    pattern,
    matches: createPathMatcher({ patterns: [pattern], exclude: [] }),
  }));
  const selected = ({ path }: DraftUpdatePath) => selectors.some(({ matches }) => matches(path));
  const conflicts = plan.conflicts.filter(selected);
  const changes = plan.kept.filter(selected);
  const unmatched = selectors
    .filter(({ matches }) => ![...conflicts, ...changes].some(({ path }) => matches(path)))
    .map(({ pattern }) => pattern);
  return { conflicts, changes, unmatched };
}
