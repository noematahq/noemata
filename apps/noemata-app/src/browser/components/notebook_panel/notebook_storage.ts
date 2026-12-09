import {
  parseFrontmatter,
  serializeFrontmatter,
} from '@noemata/frames/shared/blocks/nodes/blocks/md/frontmatter.ts';

/**
 * Notebooks live under `.local/notebooks` — a `.local` path, so they are
 * served as normal workspace files but never version-controlled (see the
 * `.local` convention in `@noemata/cwd`). Each notebook is a folder named with a
 * stable human-readable slug, holding an `index.md` whose human title rides in
 * YAML frontmatter. The folder leaves room for sibling files (attachments,
 * exports) to live alongside the document.
 */
export const NOTEBOOK_DIR = '.local/notebooks';

/** The `index.md` file each notebook folder is keyed by. */
const NOTEBOOK_INDEX = 'index.md';

/** Glob matching every notebook's index file, used to list notebooks. */
export const NOTEBOOK_GLOB = `${NOTEBOOK_DIR}/*/${NOTEBOOK_INDEX}`;

/** Glob matching every file under every notebook folder, used to bulk-delete. */
export const NOTEBOOK_ALL_GLOB = `${NOTEBOOK_DIR}/**`;

export function notebookPath(name: string): string {
  return `${NOTEBOOK_DIR}/${name}/${NOTEBOOK_INDEX}`;
}

/** The slug a notebook path was created with (its folder name). */
export function notebookName(path: string): string {
  return path.slice(NOTEBOOK_DIR.length + 1).split('/')[0];
}

export interface NotebookContent {
  title: string;
  body: string;
  /**
   * ISO 8601 time of the last save. The file store exposes no modified time, so
   * notebooks carry their own — written on every save, read back to sort and
   * label the picker. Absent for files never saved through the panel.
   */
  updated?: string;
}

/** Split a notebook file into its frontmatter (title, updated) and body. */
export function parseNotebook(text: string): NotebookContent {
  const { data, body } = parseFrontmatter(text);
  return {
    title: typeof data.title === 'string' ? data.title : '',
    ...(typeof data.updated === 'string' && { updated: data.updated }),
    body,
  };
}

/**
 * Serialize a notebook to a file. Frontmatter carries the title (when set) and
 * the `updated` timestamp (when present); with neither, the file is plain
 * Markdown. Round-trips through {@link parseNotebook}.
 */
export function serializeNotebook({ title, body, updated }: NotebookContent): string {
  const data: Record<string, unknown> = {};
  if (title.trim()) {
    data.title = title;
  }
  if (updated) {
    data.updated = updated;
  }
  return serializeFrontmatter(data, body);
}
