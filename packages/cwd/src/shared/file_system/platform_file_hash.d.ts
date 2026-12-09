import type { FileContents } from './file_contents.ts';

/**
 * Computes lowercase SHA-256 hashes for `FileContents`. Text uses UTF-8 bytes;
 * binary contents use their raw bytes. `WorkingDirectory` implementations use
 * this algorithm so hashes match across storage backends.
 *
 * The `#file_hash` import resolves to `src/server/file_system/file_hash.ts`
 * in Node and to `src/browser/file_system/file_hash.ts` under the `browser`
 * condition.
 */
export declare function hashFileContents(contents: FileContents): string;
