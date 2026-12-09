import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { COLLECTOR_INSTANCE_ENV, getCollectorInstanceId } from './collector_instance.ts';

describe('getCollectorInstanceId', () => {
  const original = process.env[COLLECTOR_INSTANCE_ENV];

  beforeEach(() => {
    delete process.env[COLLECTOR_INSTANCE_ENV];
  });
  afterEach(() => {
    if (original === undefined) {
      delete process.env[COLLECTOR_INSTANCE_ENV];
    } else {
      process.env[COLLECTOR_INSTANCE_ENV] = original;
    }
  });

  it('returns an explicit override verbatim', () => {
    process.env[COLLECTOR_INSTANCE_ENV] = 'pinned-id';
    expect(getCollectorInstanceId('feature-one')).toBe('pinned-id');
  });

  it('ignores an empty override and falls back to the worktree database or `main`', () => {
    process.env[COLLECTOR_INSTANCE_ENV] = '';
    expect([getCollectorInstanceId('feature-one'), getCollectorInstanceId(null)]).toEqual([
      'noemata_wt_feature_one',
      'main',
    ]);
  });
});
