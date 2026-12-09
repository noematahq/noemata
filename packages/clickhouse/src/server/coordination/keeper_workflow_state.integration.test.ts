import { expect, it } from 'vitest';
import { hashFileContents } from '@noemata/cwd/file_system';
import { probeKeeperMap } from '../../shared/testing/keeper_map_probe.ts';
import { createTestClient } from '../../shared/testing/test_client.ts';
import { uniqueTestPrefix } from '../../shared/testing/unique_test_prefix.ts';
import { KeeperMapCoordinator } from './keeper_map_coordinator.ts';

function hashOf(value: string): string {
  return hashFileContents({ string: value });
}

it('atomically arbitrates current workflow records and preserves them through coordination cleanup', async (ctx) => {
  const client = createTestClient();
  const prefix = uniqueTestPrefix('workflow_current');
  const lifetime = new AbortController();
  try {
    if (!(await probeKeeperMap(client, prefix))) {
      ctx.skip();
      return;
    }
    const first = new KeeperMapCoordinator({ client, prefix, database: 'default' });
    const second = new KeeperMapCoordinator({ client, prefix, database: 'default' });
    await first.ensureSchema(lifetime.signal);
    const key = 'workflow:test';
    const created = await first.compareAndSwap(
      [{ key, expectedHash: null, value: 'initial' }],
      lifetime.signal,
    );
    expect([...created]).toEqual([key]);
    const races = await Promise.all(
      [first, second].map((coordinator, index) =>
        coordinator.compareAndSwap(
          [{ key, expectedHash: hashOf('initial'), value: `attempt-${index}` }],
          lifetime.signal,
        ),
      ),
    );
    expect(races.reduce((count, result) => count + result.size, 0)).toBe(1);
    const current = (await first.readValues([key], lifetime.signal)).get(key)!;
    expect(
      await second.compareAndSwap(
        [{ key, expectedHash: hashOf(current), value: 'successor — ü' }],
        lifetime.signal,
      ),
    ).toEqual(new Set([key]));
    expect(
      await first.compareAndSwap(
        [{ key, expectedHash: hashOf(current), value: 'stale-publication' }],
        lifetime.signal,
      ),
    ).toEqual(new Set());
    await first.claim('expired', 'value', { ttlMs: 1, signal: lifetime.signal });
    await first.sweep(0, lifetime.signal);
    expect(await first.readValues([key], lifetime.signal)).toEqual(
      new Map([[key, 'successor — ü']]),
    );
    expect(await first.listValues('workflow:', lifetime.signal)).toEqual(
      new Map([[key, 'successor — ü']]),
    );
  } finally {
    lifetime.abort();
    await client.command({ query: `DROP TABLE IF EXISTS default.${prefix}_coordination SYNC` });
    await client.close();
  }
});
