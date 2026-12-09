import assert from 'node:assert/strict';
import { createReadStream, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import {
  MappingOrigins,
  nativeCategory,
  parseMemoryMappings,
  parsePerfFrame,
  parsePerfHeader,
  type PerfEvent,
} from './native_analysis.ts';

const [directory] = process.argv.slice(2);
assert(directory, 'Pass the directory containing perf.txt, phases.jsonl and smaps files');
interface Phase {
  phase: string;
  start: number;
  end: number;
  process: { rss: number; heapUsed: number; heapTotal: number; external: number };
  resourceUsage: { minorPageFault: number; majorPageFault: number };
}
const phases = readFileSync(join(directory, 'phases.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line) as Phase);
const collections = readFileSync(join(directory, 'gc.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .filter(Boolean)
  .map((line) => JSON.parse(line) as { start: number; durationSeconds: number });
const pid = Number(readFileSync(join(directory, 'pid'), 'utf8'));
const firstSmaps = readFileSync(join(directory, `${phases[0]!.phase}.smaps`), 'utf8');
const pageSize = Number(/^KernelPageSize:\s+(\d+) kB$/m.exec(firstSmaps)?.[1]) * 1024;
assert(Number.isInteger(pageSize) && pageSize > 0);
const origins = new MappingOrigins(pageSize);
const pending = new Map<number, PerfEvent>();
const faults: Record<
  string,
  {
    samples: number;
    estimatedFaults: number;
    categories: Record<string, number>;
    topFrames: Record<string, number>;
    repositoryFrames: Record<string, number>;
    duringMainThreadGC: number;
    withoutStack: number;
  }
> = {};
const syscalls: Record<
  string,
  { count: number; requestedBytes: number; categories: Record<string, number> }
> = {};
const snapshots: unknown[] = [];
const failures: Record<string, number> = {};
let nextPhase = 0;
let unmatchedExits = 0;
let lost = 0;
const add = (target: Record<string, number>, key: string, amount: number) => {
  target[key] = (target[key] ?? 0) + amount;
};
function snapshot(phase: Phase) {
  const mappings = parseMemoryMappings(
    readFileSync(join(directory!, `${phase.phase}.smaps`), 'utf8'),
  );
  const rssByOrigin: Record<string, number> = {};
  const rssByPermissions: Record<string, number> = {};
  for (const mapping of mappings) {
    add(rssByOrigin, origins.classify(mapping), mapping.rss);
    add(
      rssByPermissions,
      `${mapping.path.startsWith('/') ? 'file' : 'anonymous/special'} ${mapping.permissions}`,
      mapping.rss,
    );
  }
  snapshots.push({
    ...phase,
    rssByOrigin,
    rssByPermissions,
    mappingCount: mappings.length,
    smapsRSS: mappings.reduce((sum, mapping) => sum + mapping.rss, 0),
    smapsAnonymous: mappings.reduce((sum, mapping) => sum + mapping.anonymous, 0),
  });
}
function handle(event: PerfEvent) {
  if (event.pid !== pid) {
    return;
  }
  while (nextPhase < phases.length && phases[nextPhase]!.start < event.time) {
    snapshot(phases[nextPhase++]!);
  }
  const phase = phases.find((phase) => event.time <= phase.end);
  const phaseName = phase
    ? event.time >= phase.start
      ? `capture:${phase.phase}`
      : phase.phase
    : 'shutdown';
  if (event.name === 'page-faults') {
    const entry = (faults[phaseName] ??= {
      samples: 0,
      estimatedFaults: 0,
      categories: {},
      topFrames: {},
      repositoryFrames: {},
      duringMainThreadGC: 0,
      withoutStack: 0,
    });
    entry.samples++;
    entry.estimatedFaults += event.period;
    add(entry.categories, nativeCategory(event.stack), event.period);
    add(
      entry.topFrames,
      event.stack.find((frame) => !frame.includes('[unknown]')) ?? 'unresolved',
      event.period,
    );
    add(
      entry.repositoryFrames,
      event.stack.find(
        (frame) => frame.includes('/work/packages/') || frame.includes('/work/apps/'),
      ) ?? 'no repository frame',
      event.period,
    );
    if (
      event.tid === pid &&
      collections.some(
        (gc) => gc.start <= event.time && gc.start + gc.durationSeconds >= event.time,
      )
    ) {
      entry.duringMainThreadGC += event.period;
    }
    if (!event.stack.length) {
      entry.withoutStack += event.period;
    }
    return;
  }
  if (event.name.startsWith('syscalls:sys_enter_')) {
    pending.set(event.tid, event);
    return;
  }
  const entry = pending.get(event.tid);
  pending.delete(event.tid);
  if (!entry || entry.name.replace('enter_', 'exit_') !== event.name) {
    unmatchedExits++;
    return;
  }
  const result = BigInt.asIntN(64, BigInt(event.detail.trim()));
  if (result < 0n && result >= -4095n) {
    add(failures, entry.name, 1);
    return;
  }
  const args = Object.fromEntries(
    [...entry.detail.matchAll(/(\w+): (0x[0-9a-f]+)/g)].map((match) => [
      match[1]!,
      Number(BigInt(match[2]!)),
    ]),
  );
  const bytes = args.len ?? args.len_in ?? 0;
  const name = entry.name.replace('syscalls:sys_enter_', '');
  const key = `${phaseName} ${name}${name === 'madvise' ? ` advice=${args.behavior}` : name === 'mprotect' || name === 'mmap' ? ` prot=${args.prot}` : ''}`;
  const stats = (syscalls[key] ??= { count: 0, requestedBytes: 0, categories: {} });
  stats.count++;
  stats.requestedBytes += bytes;
  add(stats.categories, nativeCategory(entry.stack), bytes);
  if (name === 'mmap') {
    origins.add(Number(BigInt.asUintN(64, result)), bytes, entry.stack);
  } else if (name === 'munmap') {
    const start = args.addr ?? args.start;
    assert(start !== undefined);
    origins.remove(start, start + bytes);
  }
}
let current: PerfEvent | null = null;
for await (const line of createInterface({
  input: createReadStream(join(directory, 'perf.txt')),
  crlfDelay: Infinity,
})) {
  const header = parsePerfHeader(line);
  if (header) {
    if (current) {
      handle(current);
    }
    current = header;
  } else if (/PERF_RECORD_LOST|LOST.*events/i.test(line)) {
    lost++;
  } else if (current) {
    const frame = parsePerfFrame(line);
    if (frame) {
      current.stack.push(frame);
    }
  }
}
if (current) {
  handle(current);
}
while (nextPhase < phases.length) {
  snapshot(phases[nextPhase++]!);
}
const top = (values: Record<string, number>) =>
  Object.fromEntries(
    Object.entries(values)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 12),
  );
for (const entry of Object.values(faults)) {
  entry.topFrames = top(entry.topFrames);
  entry.repositoryFrames = top(entry.repositoryFrames);
}
writeFileSync(
  join(directory, 'summary.json'),
  JSON.stringify(
    {
      pid,
      pageSize,
      faults,
      syscalls,
      snapshots,
      failures,
      unmatchedExits,
      pendingEntries: pending.size,
      lostRecords: lost,
    },
    null,
    2,
  ) + '\n',
);
