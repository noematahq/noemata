import { describe, expect, test } from 'vitest';
import {
  ALERT_LEVEL_RANK,
  ALERT_LEVELS,
} from '@noemata/frames-schema/workflows/records/record_severity.ts';

describe('alert levels', () => {
  test('levels rank highest-first and the rank agrees with the ordering', () => {
    expect([...ALERT_LEVELS].sort((a, b) => ALERT_LEVEL_RANK[b] - ALERT_LEVEL_RANK[a])).toEqual([
      ...ALERT_LEVELS,
    ]);
  });
});
