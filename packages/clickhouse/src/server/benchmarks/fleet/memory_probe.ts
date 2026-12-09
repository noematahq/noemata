import { execFileSync } from 'node:child_process';
import { Session } from 'node:inspector/promises';
import { join } from 'node:path';
import v8 from 'node:v8';
import { isMainThread, threadId } from 'node:worker_threads';
import { InMemoryFragmentCode } from '@noemata/sql/plan/in_memory_fragment_code.ts';
import { InMemoryFragmentProgram } from '@noemata/sql/plan/in_memory_fragment_program.ts';
import { queryObjects } from './query_objects.ts';

const CHANNEL = 'noemata.fleet.memory';

/** The Node flag that loads this module in a process and in each of its worker threads, which then answer probes. */
export const MEMORY_PROBE_IMPORT = `--import=${import.meta.url}`;

/** How long a probe waits for the worker threads; a pool starts threads on demand, so fewer may answer. */
const PROBE_TIMEOUT_MS = 60_000;

/** What a probe asks every thread for. */
interface ProbeRequest {
  /** The directory each thread writes its heap snapshot to; `null` writes none. */
  snapshots: string | null;
  /** Whether each thread counts its fragment programs and codes ({@link FragmentProgramCounts}). */
  programs: boolean;
}

/** A probe request, or a thread's answer to one, on {@link CHANNEL}. */
type ProbeMessage = { probe: ProbeRequest } | ThreadMemory;

/** The message of a broadcast channel event; Node's DOM-style `MessageEvent` type is not generic. */
function probeMessage(event: MessageEvent): ProbeMessage {
  return event.data as ProbeMessage;
}

/** One thread's isolate statistics after full collections, in bytes. */
export interface ThreadMemory {
  threadId: number;
  heap: v8.HeapInfo;
  spaces: Record<string, { size: number; used: number; physical: number }>;
  external: number;
  arrayBuffers: number;
  /** The heap snapshot the thread wrote, when the probe asked for one. */
  snapshot: string | null;
  /** The thread's fragment programs and codes, when the probe asked for them. */
  programs: FragmentProgramCounts | null;
}

/**
 * The live in-memory fragment programs and codes of one thread after
 * collection. A kept program is one that the engine's `FragmentPrograms`
 * holds (`InMemoryFragmentProgram.kept`); the codes are those of the
 * programs' typed-code caches, and a compiled code holds its closure.
 */
export interface FragmentProgramCounts {
  programs: number;
  keptPrograms: number;
  codes: number;
  compiledCodes: number;
}

/** Statistics of every thread, the process footprint, and a `vmmap` of the process when asked for. */
export interface ProcessMemory {
  /** The main thread first, then the worker threads by thread ID. */
  threads: ThreadMemory[];
  rss: number;
  vmmap: string | null;
}

/** Counts the live fragment programs and codes of this thread with an inspector session on it. */
async function fragmentProgramCounts(): Promise<FragmentProgramCounts> {
  const session = new Session();
  session.connect();
  try {
    const programs = await queryObjects<{ programs: number; keptPrograms: number }>(
      session,
      InMemoryFragmentProgram.prototype,
      'function () { return { programs: this.length, keptPrograms: this.filter((program) => program.kept).length }; }',
    );
    const codes = await queryObjects<{ codes: number; compiledCodes: number }>(
      session,
      InMemoryFragmentCode.prototype,
      'function () { return { codes: this.length, compiledCodes: this.filter((code) => code.compiled !== null).length }; }',
    );
    return { ...programs, ...codes };
  } finally {
    session.disconnect();
  }
}

/** The macOS `vmmap` of this process; `null` where `vmmap` is unavailable or fails. */
function processMap(): string | null {
  try {
    return execFileSync('vmmap', [String(process.pid)], {
      encoding: 'utf8',
      maxBuffer: 64 * 2 ** 20,
    });
  } catch {
    return null;
  }
}

function collect(): void {
  for (let i = 0; i < 3; i++) {
    global.gc?.();
  }
}

async function threadMemory({ snapshots, programs }: ProbeRequest): Promise<ThreadMemory> {
  // The query collects garbage before it counts, so it runs before the statistics.
  const counts = programs ? await fragmentProgramCounts() : null;
  collect();
  const { external, arrayBuffers } = process.memoryUsage();
  return {
    threadId,
    heap: v8.getHeapStatistics(),
    spaces: Object.fromEntries(
      v8.getHeapSpaceStatistics().map((space) => [
        space.space_name,
        {
          size: space.space_size,
          used: space.space_used_size,
          physical: space.physical_space_size,
        },
      ]),
    ),
    external,
    arrayBuffers,
    snapshot:
      snapshots === null
        ? null
        : v8.writeHeapSnapshot(join(snapshots, `thread-${threadId}.heapsnapshot`)),
    programs: counts,
  };
}

// Loaded with `--import` so every worker thread inherits it through `execArgv`;
// a worker answers each probe on the broadcast channel.
if (!isMainThread) {
  const channel = new BroadcastChannel(CHANNEL);
  channel.unref();
  const post = (memory: ThreadMemory) => {
    channel.postMessage(memory);
  };
  const fail = (error: unknown) => {
    process.stderr.write(`Memory probe of thread ${threadId} failed: ${String(error)}\n`);
  };
  const onProbe = (event: MessageEvent) => {
    const message = probeMessage(event);
    if ('probe' in message) {
      threadMemory(message.probe).then(post, fail);
    }
  };
  channel.onmessage = onProbe;
}

/**
 * Collects the statistics of the main thread and of `workers` worker threads
 * that loaded this module, writes heap snapshots into `request.snapshots`
 * when set, and adds the `vmmap` of the process with `processMap`.
 */
export async function probeMemory(
  workers: number,
  request: ProbeRequest & { processMap: boolean },
): Promise<ProcessMemory> {
  const channel = new BroadcastChannel(CHANNEL);
  const replies: ThreadMemory[] = [];
  const probe: ProbeRequest = { snapshots: request.snapshots, programs: request.programs };
  const done = new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, PROBE_TIMEOUT_MS);
    const onReply = (event: MessageEvent) => {
      const message = probeMessage(event);
      if (!('probe' in message)) {
        replies.push(message);
        if (replies.length === workers) {
          clearTimeout(timer);
          resolve();
        }
      }
    };
    channel.onmessage = onReply;
  });
  if (workers > 0) {
    channel.postMessage({ probe });
    await done;
  }
  channel.close();
  const main = await threadMemory(probe);
  // `FLEET_MEMORY_SETTLE_MS` waits before the process map, so V8 can release pooled pages.
  await new Promise((resolve) =>
    setTimeout(resolve, Number(process.env.FLEET_MEMORY_SETTLE_MS ?? 0)),
  );
  return {
    threads: [main, ...replies.sort((a, b) => a.threadId - b.threadId)],
    rss: process.memoryUsage().rss,
    vmmap: request.processMap ? processMap() : null,
  };
}
