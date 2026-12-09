import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { FileContents } from '../../shared/file_system/file_contents.ts';

const encoder = new TextEncoder();

/**
 * Computes the lowercase SHA-256 hash of `contents` with `@noble/hashes`. Text
 * uses UTF-8 bytes; binary contents use their raw bytes.
 */
export function hashFileContents(contents: FileContents): string {
  return bytesToHex(
    sha256('string' in contents ? encoder.encode(contents.string) : contents.binary),
  );
}
