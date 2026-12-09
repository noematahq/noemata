import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('writes CPU, collected allocation and warm/retained heap profiles in a real isolate', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'bench-profiles-'));
  try {
    const script = join(directory, 'profile.mjs');
    await writeFile(
      script,
      `
import { createDiagnostics } from ${JSON.stringify(new URL('./diagnostics.mjs', import.meta.url).href)};
const d = createDiagnostics(${JSON.stringify(directory)}, 'main');
await d.start();
const until = performance.now() + 100;
while(performance.now() < until) { globalThis.values = Array.from({length:10000},(_,i)=>({value:i})); }
await new Promise(r=>setTimeout(r,300));
await d.stop();
await d.retained('owners-live');
globalThis.values = null;
await d.retained('released');
`,
    );
    await promisify(execFile)(process.execPath, ['--expose-gc', script], { timeout: 30000 });
    const cpu = JSON.parse(await readFile(join(directory, 'main.cpuprofile'), 'utf8'));
    const heap = JSON.parse(await readFile(join(directory, 'main.heapprofile'), 'utf8'));
    expect(cpu.samples.length).toBeGreaterThan(0);
    expect(heap.samples.length).toBeGreaterThan(0);
    for (const phase of ['warm', 'owners-live', 'released']) {
      const snapshot = JSON.parse(
        await readFile(join(directory, `main.${phase}.heapsnapshot`), 'utf8'),
      );
      expect(snapshot.snapshot.node_count).toBeGreaterThan(0);
    }
    const events = (await readFile(join(directory, 'main.events.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line));
    expect(events.filter((e) => e.event === 'phase').map((e) => e.phase)).toEqual([
      'warm',
      'completed',
      'owners-live',
      'released',
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 40000);
