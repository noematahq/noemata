import { expect, it } from 'vitest';
import { resolveWorkerKind, validateWorkerPoolConfig } from './resolve_worker_kind.ts';
import { WorkerPoolConfigError } from './worker_pool_error.ts';

it('resolves a kind with the shared defaults under its authored fields', () => {
  expect(
    resolveWorkerKind(
      { enabled: true, kinds: { sql: { max_threads: 4 } } },
      'sql',
      'workers.server',
    ),
  ).toEqual({
    settings: { max_threads: 4 },
    options: {
      enabled: true,
      min_threads: 0,
      max_threads: 4,
      max_queue: 64,
      idle_timeout_ms: 30_000,
    },
  });
});

it.each([
  [
    { min_threads: 12, max_threads: 8 },
    'workers.browser.kinds.sql.min_threads (12) exceeds max_threads (8)',
  ],
  [{ max_threads: 0 }, 'workers.browser.kinds.sql.max_threads must be at least 1'],
  [{ max_queue: -1 }, 'workers.browser.kinds.sql.max_queue must be a non-negative integer: -1'],
])('names the field no pool can run with: %j', (sql, message) => {
  const validating = () =>
    validateWorkerPoolConfig({ enabled: false, kinds: { sql } }, 'workers.browser');
  expect(validating).toThrow(WorkerPoolConfigError);
  expect(validating).toThrow(message);
});

it.each([
  [{ max_old_generation_size_mb: 0 }, 'max_old_generation_size_mb'],
  [{ max_old_generation_size_mb: 1.5 }, 'max_old_generation_size_mb'],
  [{ max_young_generation_size_mb: 0 }, 'max_young_generation_size_mb'],
  [{ max_young_generation_size_mb: 1.5 }, 'max_young_generation_size_mb'],
])('rejects a heap limit that is not a positive integer: %j', (sql, field) => {
  expect(() =>
    validateWorkerPoolConfig({ enabled: true, kinds: { sql } }, 'workers.server'),
  ).toThrow(`workers.server.kinds.sql.${field} must be a positive integer`);
});

it('keeps both heap limits in the resolved settings', () => {
  const sql = { max_old_generation_size_mb: 64, max_young_generation_size_mb: 16 };
  expect(
    resolveWorkerKind({ enabled: true, kinds: { sql } }, 'sql', 'workers.server').settings,
  ).toEqual(sql);
});
