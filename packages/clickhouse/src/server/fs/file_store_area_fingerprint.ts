import type { FileStoreArea } from '@noemata/cwd/file_store/areas';
import { hashFileContents } from '@noemata/cwd/file_system';

/**
 * Hash of what the tables carry per area, in declaration order: the id the
 * `area` column materializes, the pattern that selects it, its retention and
 * indexing. A store whose marker holds another fingerprint re-applies the
 * classifier and TTL clauses.
 */
export function fileStoreAreaFingerprint(areas: readonly FileStoreArea[]): string {
  const policies = areas.map(({ id, pattern, retention, indexed }) => ({
    id,
    pattern,
    retention,
    indexed,
  }));
  return hashFileContents({ string: JSON.stringify(policies) }).slice(0, 16);
}
