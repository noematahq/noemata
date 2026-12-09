import type { PublicationConflict } from '@noemata/cwd/deployment/classify_publication_path';

const KIND_LABELS: Record<PublicationConflict['kind'], string> = {
  'both-edited': 'Both edited',
  'both-added': 'Added on both sides',
  'first-run-divergent': 'Differ on first run',
  'edited-locally-deleted-remotely': 'Edited locally, deleted remotely',
  'deleted-locally-edited-remotely': 'Deleted locally, edited remotely',
};

/**
 * Formats the conflicts of a checkout for the messages of `publish`, `fetch`,
 * and `resolve`. The text starts with the number of conflicts and lists the
 * sorted paths of each kind.
 */
export function formatConflicts(conflicts: readonly PublicationConflict[]): string {
  const grouped = new Map<PublicationConflict['kind'], string[]>();
  for (const conflict of conflicts) {
    const list = grouped.get(conflict.kind) ?? [];
    list.push(conflict.path);
    grouped.set(conflict.kind, list);
  }
  const lines = [`${conflicts.length} path(s) conflict with the deployment:`];
  for (const [kind, paths] of grouped) {
    lines.push(`  ${KIND_LABELS[kind]}:`);
    for (const path of paths.sort()) {
      lines.push(`    ${path}`);
    }
  }
  return lines.join('\n');
}
