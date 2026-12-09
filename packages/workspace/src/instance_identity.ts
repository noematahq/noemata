import { InvalidInstanceIdentityError } from './instance_identity_errors.ts';

export const INSTANCE_ID_PATTERN = '^[a-z][a-z0-9-]{0,62}$';

/** Validate before using an identity in internal table names or storage scopes. */
export function assertInstanceId(value: unknown, source: string): asserts value is string {
  if (typeof value !== 'string' || !new RegExp(INSTANCE_ID_PATTERN).test(value)) {
    throw new InvalidInstanceIdentityError(source);
  }
}

/** Parses the persisted installation identity and reports malformed files with their source. */
export function parseInstanceIdentity(content: string, source: string): string {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (cause) {
    throw new InvalidInstanceIdentityError(source, { cause });
  }
  const id =
    parsed !== null && typeof parsed === 'object' && 'instance_id' in parsed
      ? parsed.instance_id
      : null;
  assertInstanceId(id, source);
  return id;
}
