import type { FileStoreNamespace } from '../file_store/file_store_namespace.ts';
import type { FileContents } from './file_contents.ts';
import { hashFileContents } from '#file_hash';

export { hashFileContents };

export function withHash<
  T extends { contents: FileContents; hash?: string; namespace?: FileStoreNamespace },
>(value: T): T & { hash: string } {
  if (!value.hash) {
    value.hash = hashFileContents(value.contents);
  }
  return value as T & { hash: string };
}
