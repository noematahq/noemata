import { createTwoFilesPatch } from 'diff';
import { textContents } from '@noemata/cwd/file_system';
import type { File } from '@noemata/cwd/file_system';

/** The file changes an upgrade proposes. */
export interface UpgradeFileReview {
  publicationSummary: string;
  workspaceSummary: string;
  /** Complete publication diff, including existing workspace edits. */
  publicationDiff: string;
  /** Changes applied to disk, including fetched files and local config. */
  workspaceDiff: string;
}

export interface UpgradeReview extends UpgradeFileReview {
  /** Workflow refs whose saved initialization progress the upgrade will discard. */
  initializing: readonly string[];
}

/** Formats every changed text file, with hash summaries for binary changes. */
export function upgradeDiff(before: readonly File[], after: readonly File[]): string {
  const old = new Map(before.map((file) => [file.path, file]));
  const next = new Map(after.map((file) => [file.path, file]));
  return [...new Set([...old.keys(), ...next.keys()])]
    .sort()
    .flatMap((path) => {
      const a = old.get(path);
      const b = next.get(path);
      if (a?.hash === b?.hash) {
        return [];
      }
      if ((a && !('string' in a.contents)) || (b && !('string' in b.contents))) {
        return [`${path}: binary ${a?.hash ?? '(absent)'} -> ${b?.hash ?? '(deleted)'}\n`];
      }
      return [
        createTwoFilesPatch(
          path,
          path,
          a ? textContents(a.contents) : '',
          b ? textContents(b.contents) : '',
          'before',
          'after',
        ),
      ];
    })
    .join('\n');
}

/** Counts added, modified, and deleted files in one review scope. */
export function upgradeSummary(before: readonly File[], after: readonly File[]): string {
  const old = new Map(before.map((file) => [file.path, file]));
  const next = new Map(after.map((file) => [file.path, file]));
  const counts = { added: 0, modified: 0, deleted: 0 };

  for (const path of [...new Set([...old.keys(), ...next.keys()])].sort()) {
    const a = old.get(path);
    const b = next.get(path);
    if (a?.hash === b?.hash) {
      continue;
    }
    const kind = !a ? 'added' : !b ? 'deleted' : 'modified';
    counts[kind]++;
  }
  if (counts.added + counts.modified + counts.deleted === 0) {
    return 'No file changes.';
  }
  return `${counts.added} added, ${counts.modified} modified, ${counts.deleted} deleted`;
}
