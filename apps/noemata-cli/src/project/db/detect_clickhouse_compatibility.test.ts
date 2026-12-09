import { describe, expect, it } from 'vitest';
import { oldestMinorVersion } from './detect_clickhouse_compatibility.ts';

describe('oldestMinorVersion', () => {
  it('returns the oldest release as major.minor', () => {
    expect(oldestMinorVersion(['26.10.2.103', '26.6.1.2455', '26.9.1.1'])).toBe('26.6');
    expect(oldestMinorVersion(['26.6.1.2455'])).toBe('26.6');
    expect(oldestMinorVersion([])).toBeNull();
  });
});
