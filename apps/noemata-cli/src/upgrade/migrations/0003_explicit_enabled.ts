import type { File } from '@noemata/cwd/file_system';
import { editAuthoredJSON, isObject } from '../helpers/authored_json.ts';

/** Preserves the implicit enabled state of complete resource and workflow declarations. */
export function upgradeExplicitEnabled(file: File): File {
  const kind = file.path.endsWith('.resources.json')
    ? 'resources'
    : file.path.endsWith('.workflows.json')
      ? 'workflows'
      : null;
  if (kind === null) {
    return file;
  }
  return editAuthoredJSON(file, (root, set) => {
    const entries = isObject(root) ? root[kind] : undefined;
    if (!isObject(entries)) {
      return;
    }
    for (const [name, entry] of Object.entries(entries)) {
      if (!isObject(entry) || Object.hasOwn(entry, 'enabled')) {
        continue;
      }
      const complete =
        kind === 'workflows'
          ? typeof entry.title === 'string' &&
            Object.hasOwn(entry, 'schedule') &&
            ('execute' in entry || 'use' in entry)
          : ['column', 'projection', 'rollup', 'use'].some((key) => Object.hasOwn(entry, key));
      if (complete) {
        set([kind, name, 'enabled'], true);
      }
    }
  });
}
