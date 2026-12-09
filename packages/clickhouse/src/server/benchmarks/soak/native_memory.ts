import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PerformanceObserver } from 'node:perf_hooks';
import { getHeapSpaceStatistics, getHeapStatistics } from 'node:v8';

const directory = process.env.SOAK_NATIVE_PATH;
const monotonicSeconds = () => Number(process.hrtime.bigint()) / 1e9;

/** Phase snapshots overlap other memory counters; smaps preserves individual mappings. */
export function captureNativeMemory(phase: string) {
  if (!directory) {
    return;
  }
  const start = monotonicSeconds();
  const processMemory = process.memoryUsage();
  const resourceUsage = process.resourceUsage();
  const heap = getHeapStatistics();
  const spaces = getHeapSpaceStatistics();
  writeFileSync(join(directory, `${phase}.smaps`), readFileSync('/proc/self/smaps'));
  appendFileSync(
    join(directory, 'phases.jsonl'),
    `${JSON.stringify({ phase, start, end: monotonicSeconds(), process: processMemory, resourceUsage, heap, spaces })}\n`,
  );
}

if (directory) {
  writeFileSync(join(directory, 'pid'), `${process.pid}\n`);
  const offset = monotonicSeconds() - performance.now() / 1000;
  const observer = new PerformanceObserver((list) => {
    appendFileSync(
      join(directory, 'gc.jsonl'),
      list
        .getEntries()
        .map((entry) =>
          JSON.stringify({
            start: offset + entry.startTime / 1000,
            durationSeconds: entry.duration / 1000,
            detail: Reflect.get(entry, 'detail'),
          }),
        )
        .join('\n') + '\n',
    );
  });
  observer.observe({ entryTypes: ['gc'] });
  captureNativeMemory('startup');
  process.once('exit', () => {
    observer.disconnect();
  });
}
