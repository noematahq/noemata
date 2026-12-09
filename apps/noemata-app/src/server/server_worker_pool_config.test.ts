import { expect, it } from 'vitest';
import { resolveWorkerKind } from '@noemata/workers/resolve_worker_kind.ts';
import { serverSQLInlineBelowCells, serverWorkerPoolConfig } from './server_worker_pool_config.ts';

const DEFAULT_KINDS = {
  sql: {
    enabled: false,
    max_threads: 4,
    idle_timeout_ms: 300_000,
    max_young_generation_size_mb: 32,
  },
  telemetry: { min_threads: 1, max_threads: 1, max_young_generation_size_mb: 32 },
};

it.each([
  [{}, true],
  [{ enabled: true }, true],
  [{ enabled: false }, false],
  [{ enabled: false, server: { enabled: true } }, false],
  [{ server: { enabled: false } }, false],
  [{ enabled: true, server: { enabled: false } }, false],
])('respects the global and server worker switches: %j', (workers, enabled) => {
  expect(serverWorkerPoolConfig(workers)).toEqual({ enabled, kinds: DEFAULT_KINDS });
});

it('keeps server SQL inline and starts exactly one telemetry worker by default', () => {
  const config = serverWorkerPoolConfig({});
  expect(
    Object.fromEntries(
      ['sql', 'telemetry'].map((kind) => [
        kind,
        resolveWorkerKind(config, kind, 'workers.server').options,
      ]),
    ),
  ).toEqual({
    sql: {
      enabled: false,
      min_threads: 0,
      max_threads: 4,
      max_queue: 64,
      idle_timeout_ms: 300_000,
    },
    telemetry: {
      enabled: true,
      min_threads: 1,
      max_threads: 1,
      max_queue: 64,
      idle_timeout_ms: 30_000,
    },
  });
});

it('lets authored kinds enable SQL and resize telemetry', () => {
  expect(
    serverWorkerPoolConfig({
      server: {
        kinds: {
          sql: { enabled: true, max_threads: 1 },
          telemetry: { min_threads: 0, max_threads: 3 },
          other: { max_threads: 3 },
        },
      },
    }).kinds,
  ).toEqual({
    sql: {
      enabled: true,
      max_threads: 1,
      idle_timeout_ms: 300_000,
      max_young_generation_size_mb: 32,
    },
    telemetry: { min_threads: 0, max_threads: 3, max_young_generation_size_mb: 32 },
    other: { max_threads: 3 },
  });
});

it('keeps SQL disabled when only its limits are authored', () => {
  const config = serverWorkerPoolConfig({ server: { kinds: { sql: { max_threads: 1 } } } });
  expect(resolveWorkerKind(config, 'sql', 'workers.server').options.enabled).toBe(false);
});

it.each([
  [{}, 0],
  [{ inline_below_cells: 1_000 }, 1_000],
  [{ inline_below_cells: 1_000, server: { inline_below_cells: 5_000 } }, 5_000],
  [{ browser: { inline_below_cells: 1_000 } }, 0],
])(
  'reads the server inline threshold from its own setting, then the global one: %j',
  (workers, cells) => {
    expect(serverSQLInlineBelowCells(workers)).toBe(cells);
  },
);
