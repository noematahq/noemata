/** Immutable credential revisions use bounded identifiers suitable for storage paths. */
export const SECRET_REVISION_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,127}(?![\\s\\S])';

/** A new managed revision identifier, `r-` followed by a UUID. */
export function newSecretRevision(): string {
  return `r-${crypto.randomUUID()}`;
}
