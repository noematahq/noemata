import { describe, expect, it } from 'vitest';
import { createServerSQLArena } from './server_shared_memory.ts';
import { serverWorkerPoolConfig } from './server_worker_pool_config.ts';

const sqlEnabled = serverWorkerPoolConfig({ server: { kinds: { sql: { enabled: true } } } });

describe('createServerSQLArena', () => {
  it('creates an arena only while the SQL pool and shared memory are enabled', () => {
    expect(createServerSQLArena({}, serverWorkerPoolConfig({}))).toBeNull();
    expect(createServerSQLArena({ enabled: false }, sqlEnabled)).toBeNull();
    const arena = createServerSQLArena({ budget_mb: 8 }, sqlEnabled)!;
    try {
      const resources = arena.resources();
      expect({
        budget: arena.arena.stats().budgetBytes,
        segment: arena.arena.handle.segmentBytes,
        minBlock: arena.arena.handle.minBlockBytes,
        // A worker receives the handle and holds no arena memory.
        allocated: arena.arena.stats().allocatedBytes,
      }).toEqual({ budget: 8 << 20, segment: 8 << 20, minBlock: 1024, allocated: 0 });
      resources.dispose();
    } finally {
      arena.dispose();
    }
  });

  it('rejects a budget that is not a power of two', () => {
    expect(() => createServerSQLArena({ budget_mb: 48 }, sqlEnabled)).toThrow(
      'shared_memory.budget_mb must be a power of two from 1 to 1024, got 48',
    );
  });
});
