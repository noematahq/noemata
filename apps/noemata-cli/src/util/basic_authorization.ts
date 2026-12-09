import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';

/** The `Authorization` value for Basic credentials. */
export function basicAuthorization(auth: BasicAuth): string {
  return `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`;
}
