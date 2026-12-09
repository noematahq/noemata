import path from 'node:path';

/**
 * Whether {@link target} resolves to a path outside {@link root}.
 *
 * Its own leaf module, importing only `node:path`, because the modules that ask
 * this question sit at very different weights and none of them should have to
 * pull a heavier graph in to answer a two-line path comparison.
 *
 * @see resolveRepoRoot for the root `integrations.external_edits` is
 * judged against.
 */
export function isOutsideRoot(root: string, target: string): boolean {
  const rel = path.relative(root, path.resolve(target));
  return rel !== '' && (rel.startsWith('..') || path.isAbsolute(rel));
}
