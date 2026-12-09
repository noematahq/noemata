import { createHash } from 'node:crypto';
import type { FileContents } from '../../shared/file_system/file_contents.ts';

/**
 * Computes the lowercase SHA-256 hash of `contents` with `node:crypto`. Text
 * uses UTF-8 bytes; binary contents use their raw bytes.
 */
export function hashFileContents(contents: FileContents): string {
  const hash = createHash('sha256');
  if ('string' in contents) {
    hash.update(contents.string, 'utf8');
  } else {
    hash.update(contents.binary);
  }
  return hash.digest('hex');
}
