import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { cpus, release } from 'node:os';
import { getHeapStatistics } from 'node:v8';
import type { SoakConfig } from './config.ts';

const [action, directory] = process.argv.slice(2);
assert((action === 'record' || action === 'measure') && directory);
const memory = () => ({ ...process.memoryUsage(), maxRSS: process.resourceUsage().maxRSS * 1024 });
const loaded = memory();
const config = JSON.parse(await readFile(join(directory, 'config.json'), 'utf8')) as SoakConfig;
assert(config.control);
const rows: { phase: string; cpuMs: number; wallMs: number; memory: ReturnType<typeof memory> }[] =
  [];
async function step<T>(phase: string, work: () => Promise<T>): Promise<T> {
  const cpu = process.cpuUsage();
  const start = performance.now();
  const result = await work();
  const elapsed = process.cpuUsage(cpu);
  rows.push({
    phase,
    cpuMs: (elapsed.user + elapsed.system) / 1000,
    wallMs: performance.now() - start,
    memory: memory(),
  });
  if (process.env.SOAK_NATIVE_PATH) {
    const { captureNativeMemory } = await import('./native_memory.ts');
    captureNativeMemory(phase);
  }
  return result;
}
const { runControl } = await step('modules', () => import('./control_workload.ts'));
const diagnostics = process.env.SOAK_DIAGNOSTICS_PATH
  ? await import('./diagnostics.ts').then(({ createDiagnostics }) =>
      createDiagnostics(process.env.SOAK_DIAGNOSTICS_PATH!, false),
    )
  : null;
let peakRSS = memory().rss;
const timer = setInterval(() => {
  peakRSS = Math.max(peakRSS, process.memoryUsage.rss());
}, 50);
const observeLive = async () => {
  if (action === 'measure') {
    assert.doesNotMatch(
      process.platform === 'linux' ? await readFile('/proc/self/maps', 'utf8') : '',
      /libchdb\.so|chdb_node\.node/,
    );
    await diagnostics?.capture('completed');
    const idleStart = performance.now();
    for (const deadline of [
      ...new Set([Math.min(5000, config.control!.idleMs), config.control!.idleMs]),
    ]) {
      await step(
        `idle-${deadline}`,
        () =>
          new Promise<void>((resolve) =>
            setTimeout(resolve, Math.max(0, idleStart + deadline - performance.now())),
          ),
      );
    }
    await diagnostics?.capture('idle');
    await diagnostics?.collect('owners-live');
  }
};
let result;
try {
  result = await runControl({ action, directory, control: config.control, step, observeLive });
} finally {
  clearInterval(timer);
}
const final = memory();
await diagnostics?.collect('released');
await diagnostics?.reduceMemory();
await diagnostics?.close();
assert(global.gc);
for (let index = 0; index < 3; index++) {
  await new Promise<void>((resolve) => setImmediate(resolve));
  global.gc();
}
process.stdout.write(
  `${JSON.stringify({ ...result, config, node: process.version, platform: process.platform, architecture: process.arch, kernel: release(), cpu: cpus()[0]?.model, heapLimit: getHeapStatistics().heap_size_limit, loaded, rows, peakRSS: Math.max(peakRSS, final.rss), final, released: memory() })}\n`,
);
