import type { FileContents } from './file_contents.ts';

export interface FileEntry {
  path: string;
  hash: string;
}

/** A file to read: the contents at `hash`, or the current contents of `path` when `hash` is `null`. */
export interface FileRead {
  path: string;
  hash: string | null;
}

export interface File {
  path: string;
  hash: string;
  contents: FileContents;
}
