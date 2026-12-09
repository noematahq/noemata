import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, relative } from 'node:path';

/** @param {string} file */
export async function sha256(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) {
    hash.update(chunk);
  }
  return hash.digest('hex');
}

/** @param {string} directory @param {string} root @returns {Promise<import("./types.ts").Artifact[]>} */
export async function inventory(directory, root = directory) {
  const entries = [];
  for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) =>
    a.name.localeCompare(b.name),
  )) {
    const path = join(directory, item.name);
    if (item.isDirectory()) {
      entries.push(...(await inventory(path, root)));
    } else if (item.isFile()) {
      entries.push({
        path: relative(root, path),
        bytes: (await stat(path)).size,
        sha256: await sha256(path),
      });
    } else {
      throw new Error(`Artifact must be a regular file: ${path}`);
    }
  }
  return entries;
}

/** @param {string} directory @param {import("./types.ts").Measurement} run @returns {Promise<import("./types.ts").MeasurementResult>} */
export async function verifyRun(directory, run) {
  const result = JSON.parse(await readFile(join(directory, 'result.json'), 'utf8'));
  assert.deepEqual(result.collector.failures, []);
  assert.equal(result.collector.missing, 0);
  assert.match(result.verification, /^[a-f0-9]{64}$/);
  const kinds = run.mode === 'both' ? ['sql', 'telemetry'] : [];
  assert.deepEqual(
    result.pacing.pools.map((/** @type {{kind:string}} */ p) => p.kind).sort(),
    kinds,
  );
  assert.equal(result.pacing.atomics, 'default');
  assert(result.pacing.maxActive > 0 && result.pacing.maxActive <= 4);
  for (const value of [
    result.cpuMs,
    result.wallMs,
    result.peakRSS,
    result.memoryAccounting.peakCombinedHeap,
    result.released.rss,
    result.released.heapUsed,
  ]) {
    assert(Number.isFinite(value) && value >= 0, 'Missing or invalid measurement');
  }
  for (const name of [
    'stdout.log',
    'stderr.log',
    'completed-native.json',
    'owners-live-native.json',
    'released-native.json',
  ]) {
    await stat(join(directory, name));
  }
  if (run.diagnostic) {
    for (const name of ['main', ...kinds]) {
      const cpu = JSON.parse(await readFile(join(directory, `${name}.cpuprofile`), 'utf8'));
      assert(cpu.nodes.length > 0 && cpu.samples.length > 0, `Empty CPU profile: ${name}`);
      const allocation = JSON.parse(await readFile(join(directory, `${name}.heapprofile`), 'utf8'));
      assert(allocation.head && allocation.samples.length > 0, `Empty allocation profile: ${name}`);
      // Snapshots can exceed the JS string limit. Validate the header without materializing them.
      for (const phase of ['warm', 'owners-live', ...(name === 'main' ? ['released'] : [])]) {
        const file = join(directory, `${name}.${phase}.heapsnapshot`);
        assert((await stat(file)).size > 1024, `Empty heap snapshot: ${file}`);
        const stream = createReadStream(file, { start: 0, end: 1023 });
        let header = '';
        for await (const chunk of stream) {
          header += chunk;
        }
        assert(
          header.includes('"snapshot"') && header.includes('"meta"'),
          `Invalid heap snapshot: ${file}`,
        );
      }
      const events = (await readFile(join(directory, `${name}.events.jsonl`), 'utf8'))
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line));
      assert(events.some((e) => e.event === 'profiles-start'));
      assert(events.some((e) => e.event === 'profiles-stop'));
      assert(events.some((e) => e.event === 'memory'));
    }
  }
  return {
    ...run,
    verification: result.verification,
    occurrences: result.occurrences,
    cpu_ms: result.cpuMs,
    wall_ms: result.wallMs,
    peak_rss_bytes: result.peakRSS,
    peak_combined_heap_bytes: result.memoryAccounting.peakCombinedHeap,
    remaining_rss_bytes: result.released.rss,
    remaining_heap_bytes: result.released.heapUsed,
    warmed: result.benchmark.measured,
  };
}

/** @param {import("./types.ts").MeasurementResult[]} rows */
export function summarize(rows) {
  /** @type {Map<string, import("./types.ts").MeasurementResult[]>} */
  const groups = new Map();
  for (const row of rows.filter((r) => !r.diagnostic)) {
    const key = `${row.revision}/${row.mode}`;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  return Object.fromEntries(
    [...groups].map(([key, values]) => [
      key,
      {
        runs: values.length,
        ...Object.fromEntries(
          /** @type {const} */ ([
            'cpu_ms',
            'wall_ms',
            'peak_rss_bytes',
            'peak_combined_heap_bytes',
            'remaining_rss_bytes',
            'remaining_heap_bytes',
          ]).map((metric) => [
            metric,
            {
              mean: values.reduce((sum, row) => sum + row[metric], 0) / values.length,
              min: Math.min(...values.map((r) => r[metric])),
              max: Math.max(...values.map((r) => r[metric])),
            },
          ]),
        ),
      },
    ]),
  );
}
