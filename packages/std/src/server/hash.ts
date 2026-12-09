import { createHash } from 'node:crypto';
import { stringify } from '../shared/stringify.ts';

type Algorithm = 'sha256';

export function hash(
  record: Record<string, any>,
  opts?: {
    algorithm?: Algorithm;
    digestBytes?: number;
    encoding?:
      | 'hex' // [0-9a-f]
      | 'base64url'; // [A-Za-z0-9_-]
  },
) {
  const str = stringify(record);

  const algorithm = opts?.algorithm ?? 'sha256';
  const encoding = opts?.encoding ?? 'base64url';

  let db: number;

  switch (algorithm) {
    case 'sha256':
      db = opts?.digestBytes ?? 32;
      if (db < 8 || db > 32) {
        throw new Error(`digestBytes must be between 8 and 32 for SHA-256`);
      }
      break;
  }

  return createHash(algorithm).update(str).digest().subarray(0, db).toString(encoding);
}
