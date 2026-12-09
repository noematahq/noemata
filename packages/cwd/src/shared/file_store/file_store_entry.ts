import type { FileEntry } from '../file_system/file.ts';
import type { FileStoreNamespace } from './file_store_namespace.ts';
import type { FileStoreVersion } from './file_store_version.ts';

export interface FileStoreEntry extends FileEntry {
  version: FileStoreVersion;
  namespace: FileStoreNamespace;
}

export interface FileStoreEntrySoftDeleted extends FileEntry {
  deleted: true;
  namespace: string;
}
