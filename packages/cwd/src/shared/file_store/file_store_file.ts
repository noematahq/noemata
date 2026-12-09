import type { FileContents } from '../file_system/file_contents.ts';
import type { FileStoreEntry } from './file_store_entry.ts';

export interface FileStoreFile extends FileStoreEntry {
  contents: FileContents;
}
