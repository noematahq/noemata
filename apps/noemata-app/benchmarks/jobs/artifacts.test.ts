import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { inventory, sha256, summarize, verifyRun } from './artifacts.mjs';

it('hashes files and refuses missing diagnostics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-artifacts-'));
  try {
    const result = {
      collector: { failures: [], missing: 0 },
      verification: 'a'.repeat(64),
      pacing: { pools: [], atomics: 'default', maxActive: 4 },
      cpuMs: 1,
      wallMs: 1,
      peakRSS: 1,
      memoryAccounting: { peakCombinedHeap: 1 },
      released: { rss: 1, heapUsed: 1 },
      benchmark: {},
    };
    await writeFile(join(root, 'result.json'), JSON.stringify(result));
    for (const name of [
      'stdout.log',
      'stderr.log',
      'completed-native.json',
      'owners-live-native.json',
      'released-native.json',
    ]) {
      await writeFile(join(root, name), '{}');
    }
    expect((await inventory(root)).find((f: { path: string }) => f.path === 'result.json')).toEqual(
      {
        path: 'result.json',
        bytes: Buffer.byteLength(JSON.stringify(result)),
        sha256: await sha256(join(root, 'result.json')),
      },
    );
    await expect(
      verifyRun(root, { revision: 'main', label: 'test', mode: 'none', diagnostic: true }),
    ).rejects.toThrow();
    await expect(
      verifyRun(root, { revision: 'main', label: 'test', mode: 'none', diagnostic: false }),
    ).resolves.toMatchObject({
      verification: 'a'.repeat(64),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('excludes profile overhead from comparison summaries', () => {
  const row = {
    revision: 'main',
    label: 'test',
    verification: 'a'.repeat(64),
    occurrences: 6000,
    warmed: {},
    mode: 'both',
    diagnostic: false,
    cpu_ms: 10,
    wall_ms: 10,
    peak_rss_bytes: 20,
    peak_combined_heap_bytes: 10,
    remaining_rss_bytes: 5,
    remaining_heap_bytes: 2,
  };
  expect(
    summarize([row, { ...row, cpu_ms: 20 }, { ...row, diagnostic: true, cpu_ms: 1000 }]),
  ).toMatchObject({ 'main/both': { runs: 2, cpu_ms: { mean: 15, min: 10, max: 20 } } });
});
