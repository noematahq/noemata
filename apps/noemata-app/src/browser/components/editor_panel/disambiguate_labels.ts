/**
 * Compute disambiguated labels for a set of file paths.
 *
 * When multiple paths share the same basename, progressively prepends parent
 * directory segments until each label is unique — so tabs that all end in
 * `index.frame.json` stay distinguishable.
 *
 * Example:
 *   `['src/utils/index.ts', 'packages/core/index.ts', 'readme.md']`
 *     → `['utils/index.ts', 'core/index.ts', 'readme.md']`
 */
export function disambiguateLabels(paths: string[]): Map<string, string> {
  const result = new Map<string, string>();

  // Group paths by their basename.
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const basename = path.split('/').pop() ?? path;
    let group = groups.get(basename);
    if (!group) {
      group = [];
      groups.set(basename, group);
    }
    group.push(path);
  }

  for (const [basename, group] of groups) {
    if (group.length === 1) {
      result.set(group[0]!, basename);
      continue;
    }

    // Split each path into segments (reversed for bottom-up comparison).
    const segmentsList = group.map((p) => p.split('/'));

    // Find the minimum number of trailing segments that make each path unique.
    for (let i = 0; i < group.length; i++) {
      const segments = segmentsList[i]!;
      let depth = 1;

      while (depth < segments.length) {
        const candidate = segments.slice(segments.length - depth - 1).join('/');
        const isUnique = segmentsList.every((other, j) => {
          if (j === i) {
            return true;
          }
          return other.slice(other.length - depth - 1).join('/') !== candidate;
        });

        if (isUnique) {
          break;
        }
        depth++;
      }

      const label = segments.slice(segments.length - depth - 1).join('/');
      result.set(group[i]!, label);
    }
  }

  return result;
}
