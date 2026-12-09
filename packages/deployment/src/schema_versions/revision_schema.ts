import type { RevisionSchema } from '@noemata/cwd/deployment/schema_version';
import { SCHEMA_VERSION_HASHES } from './schema_version_snapshots.ts';

/**
 * Returns what a revision at `schemaVersion` records: the version and the
 * hash of this build's schemas for it. The hash is absent when this build
 * holds no snapshot of the version.
 */
export function revisionSchemaOf(schemaVersion: number): RevisionSchema {
  const hash = SCHEMA_VERSION_HASHES.get(schemaVersion);
  return { schema_version: schemaVersion, ...(hash === undefined ? {} : { schema_hash: hash }) };
}
