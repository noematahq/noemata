import { expect, it } from 'vitest';
import { withKindDefaults } from './worker_kind_defaults.ts';

const defaults = { min_threads: 4, max_threads: 8, idle_timeout_ms: 1_800_000 };

it.each([
  [undefined, { min_threads: 4, max_threads: 8, idle_timeout_ms: 1_800_000 }],
  [{ max_threads: 2 }, { min_threads: 2, max_threads: 2, idle_timeout_ms: 1_800_000 }],
  [
    { min_threads: 1, idle_timeout_ms: 0 },
    { min_threads: 1, max_threads: 8, idle_timeout_ms: 0 },
  ],
  [
    { enabled: false },
    { enabled: false, min_threads: 4, max_threads: 8, idle_timeout_ms: 1_800_000 },
  ],
])('fills %j from the defaults', (authored, expected) => {
  expect(withKindDefaults(defaults, authored)).toEqual(expected);
});

it('leaves the minimum alone when only the pool default bounds it', () => {
  expect(withKindDefaults({ min_threads: 2, idle_timeout_ms: 300_000 }, undefined)).toEqual({
    min_threads: 2,
    idle_timeout_ms: 300_000,
  });
});
