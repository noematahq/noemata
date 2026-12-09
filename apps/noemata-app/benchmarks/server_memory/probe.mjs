import { appendFileSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { isMainThread, threadId, workerData } from 'node:worker_threads';
import { getHeapStatistics, getHeapSpaceStatistics, writeHeapSnapshot } from 'node:v8';
import { Session } from 'node:inspector/promises';

const outputDirectory = process.env.MEMORY_BENCHMARK_DIR;
if (outputDirectory) {
  const directory = outputDirectory;
  const file = join(directory, `thread-${threadId}.jsonl`);
  const kind = isMainThread ? 'main' : (workerData?.kind ?? 'unknown');
  const session = isMainThread && process.env.MEMORY_BENCHMARK_PROFILE ? new Session() : null;
  /** @type {string | null} */
  let lastCommand = null;
  let busy = false;
  let sampling = false;
  session?.connect();
  const workers = session
    ? await import('./worker_profiles.mjs').then(({ workerProfiles }) =>
        workerProfiles(session, directory),
      )
    : null;
  function sample() {
    const row = {
      time: Date.now(),
      pid: process.pid,
      threadId,
      kind,
      memory: process.memoryUsage(),
      heap: getHeapStatistics(),
      spaces: getHeapSpaceStatistics(),
      cpu: process.threadCpuUsage(),
      processCPU: isMainThread ? process.cpuUsage() : null,
      usage: process.resourceUsage(),
      smaps: isMainThread ? readFileSync('/proc/self/smaps_rollup', 'utf8') : null,
      cgroup: isMainThread
        ? Object.fromEntries(
            ['memory.current', 'memory.peak', 'memory.stat', 'memory.events'].map((name) => [
              name,
              readFileSync(`/sys/fs/cgroup/${name}`, 'utf8'),
            ]),
          )
        : null,
    };
    appendFileSync(file, JSON.stringify(row) + '\n');
  }
  async function command() {
    if (!session || !workers || busy || !existsSync(join(directory, 'command.json'))) {
      return;
    }
    const text = readFileSync(join(directory, 'command.json'), 'utf8');
    if (text === lastCommand) {
      return;
    }
    lastCommand = text;
    busy = true;
    try {
      const { id, action } = JSON.parse(text);
      if (action === 'snapshot') {
        writeHeapSnapshot(join(directory, `${id}-${threadId}.heapsnapshot`));
      }
      await workers(id, action);
      if (action === 'start') {
        await session.post('HeapProfiler.startSampling', {
          samplingInterval: 65536,
          includeObjectsCollectedByMajorGC: true,
          includeObjectsCollectedByMinorGC: true,
        });
        sampling = true;
      } else if (action === 'stop' && sampling) {
        const { profile } = await session.post('HeapProfiler.stopSampling');
        writeFileSync(join(directory, `${id}-${threadId}.heapprofile`), JSON.stringify(profile));
        sampling = false;
      }
      appendFileSync(
        join(directory, 'commands.jsonl'),
        JSON.stringify({ time: Date.now(), id, action, threadId, kind }) + '\n',
      );
    } finally {
      busy = false;
    }
  }
  sample();
  const timer = setInterval(() => {
    sample();
    void command();
  }, 500);
  timer.unref();
  process.once('exit', () => {
    clearInterval(timer);
    session?.disconnect();
  });
}
