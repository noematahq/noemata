import { MemoryFileContentCache, type FileContentCache } from '@noemata/cwd/layered/content_cache';

/**
 * The contents one publication call shares between its directories: the
 * plan, the served revision, and the proposed revision. A file that two of
 * them read, such as a retained workflow file, is read from the history once.
 * The cache lives as long as the call that created it, so it holds the files
 * of one user's draft and of the revision that user reads.
 */
export function publicationContents(): FileContentCache {
  return new MemoryFileContentCache({ maxBytes: 16 * 1024 * 1024, maxEntryBytes: 1024 * 1024 });
}
