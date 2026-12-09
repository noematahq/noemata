import castArray from 'lodash-es/castArray.js';
import uniq from 'lodash-es/uniq.js';
import type { FileStoreNamespaceFilter, FileStoreVersionFilter } from '@noemata/cwd/file_store';

export interface ClickHouseFileStoreVersionRequest {
  path: string;
  namespace: FileStoreNamespaceFilter;
  version: FileStoreVersionFilter;
}
/**
 * Stable string key for deduplication. `\x00` separates fields,
 * `\x01` separates array elements. Namespace order matters for ranking so
 * it is preserved; version order is sorted for canonical keying.
 */

export function createVersionRequestKey(request: ClickHouseFileStoreVersionRequest): string {
  const ns = uniq(castArray(request.namespace ?? []));
  const ver = uniq(castArray(request.version ?? [])).sort();
  return `${request.path}\x00${ns.join('\x01')}\x00${ver.join('\x01')}`;
}
