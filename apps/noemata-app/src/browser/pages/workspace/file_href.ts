import type { ResolvedFileTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';

/**
 * The path of file links, which name the file in the query. Loading the path
 * opens the file, or the file browser without a file, in the editor panel.
 */
const FILES_PATH = '/workspace';

const FILE_KEY = 'file';
const ENTRY_KEY = 'entry';

/**
 * The href of a file link: {@link FILES_PATH} with `file` set to the path
 * and, for an entry, `entry` set to its name.
 */
export function fileHref({ path, entry }: ResolvedFileTarget['file']): string {
  const search = new URLSearchParams({ [FILE_KEY]: path });
  if (entry !== null) {
    search.set(ENTRY_KEY, entry);
  }
  return `${FILES_PATH}?${search}`;
}

/**
 * The file a URL built by {@link fileHref} names, or `null` for any other
 * URL. Accepts an anchor, whose `pathname` and `search` are already resolved.
 */
export function fileOfHref(url: {
  pathname: string;
  search: string;
}): ResolvedFileTarget['file'] | null {
  return url.pathname === FILES_PATH ? fileOfSearch(new URLSearchParams(url.search)) : null;
}

/** The file a file link's query names, or `null` without a `file` param. */
export function fileOfSearch(search: URLSearchParams): ResolvedFileTarget['file'] | null {
  const path = search.get(FILE_KEY);
  if (path === null || path === '') {
    return null;
  }
  return { path, entry: search.get(ENTRY_KEY) || null };
}
