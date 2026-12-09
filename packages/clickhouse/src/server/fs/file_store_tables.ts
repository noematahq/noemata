import type {
  FileStoreDeletion,
  FileStoreNamespace,
  FileStoreVersion,
} from '@noemata/cwd/file_store';

export interface FileVersionRow {
  path: string;
  namespace: FileStoreNamespace;
  hash: string;
  version: FileStoreVersion;
  created_at: number;
  deletion: FileStoreDeletion;
}
