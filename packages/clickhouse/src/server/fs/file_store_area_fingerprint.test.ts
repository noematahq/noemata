import { describe, expect, it } from 'vitest';
import {
  DEFAULT_FILE_STORE_AREAS,
  WORKFLOW_RUNS_AREA,
  WORKFLOW_STATE_AREA,
} from '@noemata/cwd/file_store/areas';
import { fileStoreAreaFingerprint } from './file_store_area_fingerprint.ts';

describe('fileStoreAreaFingerprint', () => {
  it('ignores object property order and consistency', () => {
    const reordered = DEFAULT_FILE_STORE_AREAS.map(
      ({ indexed, consistency, retention, pattern, id }) => ({
        indexed,
        consistency: consistency === 'atomic' ? ('eventual' as const) : ('atomic' as const),
        retention,
        pattern,
        id,
      }),
    );
    expect(fileStoreAreaFingerprint(reordered)).toBe(
      fileStoreAreaFingerprint(DEFAULT_FILE_STORE_AREAS),
    );
  });

  it('changes for id, policy, and first-match precedence changes', () => {
    const original = fileStoreAreaFingerprint([WORKFLOW_RUNS_AREA, WORKFLOW_STATE_AREA]);
    const variants = [
      [{ ...WORKFLOW_RUNS_AREA, id: 'renamed' }, WORKFLOW_STATE_AREA],
      [{ ...WORKFLOW_RUNS_AREA, pattern: '**/other/**' }, WORKFLOW_STATE_AREA],
      [{ ...WORKFLOW_RUNS_AREA, retention: { expire_after: { days: 7 } } }, WORKFLOW_STATE_AREA],
      [{ ...WORKFLOW_RUNS_AREA, indexed: true }, WORKFLOW_STATE_AREA],
      [WORKFLOW_STATE_AREA, WORKFLOW_RUNS_AREA],
    ];
    expect(variants.map((areas) => fileStoreAreaFingerprint(areas) === original)).toEqual([
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});
