import { mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type CDP from 'chrome-remote-interface';
import { connectCdp, readTargetPid, tryConnectCdp } from './attach/cdp_client.ts';
import { findPidByPort } from './attach/find_pid.ts';
import { spawnInspectable, type SpawnedInspectable } from './attach/spawn_inspectable.ts';
import { startCpuCapture, type CpuCaptureHandle } from './capture/cpu.ts';
import { startHeapSamplingCapture, type HeapSamplingHandle } from './capture/heap_sampling.ts';
import { prepareHeapSnapshot, type HeapSnapshotHandle } from './capture/heap_snapshot.ts';
import { InspectorConflictError, InvalidProfileOptionsError } from './errors.ts';
import type { AttachTarget, ProfileKind, ProfileOptions, ProfileResult } from './types.ts';

const DEFAULT_INSPECTOR_PORT = 9229;
/** How long to wait for a child to exit naturally before forcing it down. */
const NATURAL_EXIT_GRACE_MS = 2_000;
/** How long to wait for SIGTERM to take effect before escalating to SIGKILL. */
const SIGTERM_GRACE_MS = 1_000;

function extensionFor(kind: ProfileKind): string {
  if (kind.type === 'cpu') {
    return '.cpuprofile';
  }
  if (kind.mode === 'sampling') {
    return '.heapprofile';
  }
  return '.heapsnapshot';
}

function defaultFileName(kind: ProfileKind): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const tag = kind.type === 'cpu' ? 'cpu' : `heap-${kind.mode}`;
  return `${stamp}-${tag}`;
}

/**
 * Validate the options up front, before any timers/listeners are
 * registered or any side effects occur. Each failure mode here is a
 * caller bug, not a transient runtime issue.
 */
export function validateOptions(options: ProfileOptions, inspectorPort: number): void {
  const target = options.target;
  if (target.type === 'spawn') {
    if (options.kind.type === 'heap' && options.kind.mode === 'snapshot') {
      throw new InvalidProfileOptionsError(
        'Heap snapshots cannot be captured against a spawned target: the child exits before the snapshot finishes streaming. Use a running process target instead.',
      );
    }
    if (target.command.length === 0) {
      throw new InvalidProfileOptionsError('spawn target command is empty');
    }
    return;
  }
  // pid / port targets both attach via SIGUSR1, which only ever opens
  // the default inspector port — refuse a mismatched --inspector-port.
  if (target.type === 'pid') {
    if (!Number.isInteger(target.pid) || target.pid <= 0) {
      throw new InvalidProfileOptionsError(
        `pid target requires a positive integer pid (got ${String(target.pid)})`,
      );
    }
  } else {
    if (!Number.isInteger(target.port) || target.port <= 0) {
      throw new InvalidProfileOptionsError(
        `port target requires a positive integer port (got ${String(target.port)})`,
      );
    }
  }
  if (inspectorPort !== DEFAULT_INSPECTOR_PORT) {
    throw new InvalidProfileOptionsError(
      `Attaching to an existing process uses SIGUSR1, which always opens the inspector on port ${DEFAULT_INSPECTOR_PORT}. Either omit --inspector-port or start the target with --inspect=<port> yourself.`,
    );
  }
}

async function resolvePid(target: AttachTarget): Promise<number> {
  if (target.type === 'pid') {
    return target.pid;
  }
  if (target.type === 'port') {
    return findPidByPort(target.port);
  }
  return -1;
}

type CaptureHandle = CpuCaptureHandle | HeapSamplingHandle | HeapSnapshotHandle;

async function startCapture(
  client: CDP.Client,
  kind: ProfileKind,
  options: { heapSamplingIntervalBytes?: number; cpuSamplingIntervalUs?: number },
): Promise<CaptureHandle> {
  if (kind.type === 'cpu') {
    return startCpuCapture(client, options.cpuSamplingIntervalUs);
  }
  if (kind.mode === 'sampling') {
    return startHeapSamplingCapture(client, options.heapSamplingIntervalBytes);
  }
  return prepareHeapSnapshot(client);
}

/** Resolves to true if the child exited within `ms`, false otherwise. */
async function awaitExitOrTimeout(spawned: SpawnedInspectable, ms: number): Promise<boolean> {
  if (spawned.child.exitCode !== null) {
    return true;
  }
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([
    spawned.exited.then(() => undefined),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  if (timer) {
    clearTimeout(timer);
  }
  return spawned.child.exitCode !== null;
}

/**
 * Send SIGTERM and, if the child doesn't exit within the grace window,
 * SIGKILL. Quiet about kill failures — the child may already be gone.
 */
async function forceKillChild(spawned: SpawnedInspectable): Promise<void> {
  try {
    spawned.child.kill('SIGTERM');
  } catch {
    return;
  }
  if (await awaitExitOrTimeout(spawned, SIGTERM_GRACE_MS)) {
    return;
  }
  try {
    spawned.child.kill('SIGKILL');
  } catch {
    // Child went away between checks; nothing to do.
  }
}

/**
 * Attach to (or spawn) a Node.js process, collect a CPU or heap profile
 * for the configured window, and write the result to disk. Returns the
 * file path, the captured content, and timing metadata.
 *
 * `durationMs` measures the profile window itself (from `Profiler.start`
 * to the moment we read the result back over CDP). It does NOT include
 * the child-shutdown grace period or the file write.
 *
 * Termination conditions:
 *   - `signal` is aborted
 *   - `timeoutMs` elapses
 *   - the spawned target exits on its own (for `type: 'spawn'`)
 */
export async function profile(options: ProfileOptions): Promise<ProfileResult> {
  const inspectorPort = options.inspectorPort ?? DEFAULT_INSPECTOR_PORT;
  validateOptions(options, inspectorPort);

  const outDir = options.outDir ?? tmpdir();
  await mkdir(outDir, { recursive: true });

  const baseName = options.fileName ?? defaultFileName(options.kind);
  const filePath = join(outDir, `${baseName}${extensionFor(options.kind)}`);

  const internalAbort = new AbortController();
  const onExternalAbort = (): void => internalAbort.abort(options.signal?.reason);
  if (options.signal) {
    if (options.signal.aborted) {
      internalAbort.abort(options.signal.reason);
    } else {
      options.signal.addEventListener('abort', onExternalAbort, { once: true });
    }
  }

  let timeout: NodeJS.Timeout | undefined;
  if (options.timeoutMs !== undefined) {
    timeout = setTimeout(() => internalAbort.abort(new Error('timeout')), options.timeoutMs);
  }

  const target = options.target;
  let pid = await resolvePid(target);
  let spawned: SpawnedInspectable | undefined;
  let client: CDP.Client | undefined;
  let startedAt: number;
  let profileEndedAt: number;
  let content: string | undefined;
  let completed = false;

  try {
    if (target.type === 'spawn') {
      spawned = spawnInspectable({
        command: target.command,
        cwd: target.cwd,
        env: target.env,
        inheritStdio: target.inheritStdio ?? true,
        inspectorPort,
        signal: internalAbort.signal,
      });
      pid = await spawned.inspectorReady;
      client = await connectCdp({
        port: inspectorPort,
        signal: internalAbort.signal,
      });
    } else {
      client = await attachToRunningProcess({
        pid,
        inspectorPort,
        signal: internalAbort.signal,
      });
    }

    options.onAttached?.({ pid });

    startedAt = Date.now();
    const session = await startCapture(client, options.kind, {
      heapSamplingIntervalBytes: options.heapSamplingIntervalBytes,
      cpuSamplingIntervalUs: options.cpuSamplingIntervalUs,
    });

    if (spawned) {
      // Release the child from --inspect-wait so it begins executing JS.
      await client.Runtime.runIfWaitingForDebugger();
      options.onSpawnedRunning?.();
    }

    await waitForTermination({
      abortSignal: internalAbort.signal,
      spawnedExitImminent: spawned?.exitImminent,
    });

    content = await session.stop();
    profileEndedAt = Date.now();
    completed = true;
  } finally {
    if (timeout) {
      clearTimeout(timeout);
    }
    if (options.signal) {
      options.signal.removeEventListener('abort', onExternalAbort);
    }
    if (client) {
      await client.close().catch(() => {});
    }
    if (spawned) {
      // Success path: the child was paused at "Waiting for the debugger
      // to disconnect" and our client.close() above released it — give
      // it a chance to run its `process.on('exit')` handlers naturally.
      // Error path: the child may be stuck at --inspect-wait or
      // mid-script with no way to know we're done; abort the internal
      // signal (which causes spawn_inspectable to SIGTERM) and skip
      // the natural-exit wait.
      if (completed) {
        if (!(await awaitExitOrTimeout(spawned, NATURAL_EXIT_GRACE_MS))) {
          await forceKillChild(spawned);
        }
      } else {
        internalAbort.abort();
        if (!(await awaitExitOrTimeout(spawned, SIGTERM_GRACE_MS))) {
          await forceKillChild(spawned);
        }
      }
    }
  }

  // `content` and `completed` are set together inside the try block, so
  // when control reaches here without an exception both are populated.
  if (!completed || content === undefined) {
    throw new Error('profile() finally ran without completing — should be unreachable');
  }

  await writeFile(filePath, content, 'utf-8');
  return {
    pid,
    kind: options.kind,
    filePath,
    content,
    startedAt,
    endedAt: profileEndedAt,
    durationMs: profileEndedAt - startedAt,
  };
}

/**
 * Attach to an already-running process. Tries the existing inspector
 * first — Node leaves it listening across CDP disconnects, and the
 * target may have been started with `--inspect`. Only sends `SIGUSR1`
 * if no inspector is reachable; otherwise the redundant signal makes
 * Node print "Starting inspector on 127.0.0.1:9229 failed: address
 * already in use" on the target's own stderr.
 *
 * The PID reported by the inspector is then verified via
 * `Runtime.evaluate('process.pid')` so we don't silently attach to an
 * unrelated process that happens to hold the same port.
 */
async function attachToRunningProcess({
  pid,
  inspectorPort,
  signal,
}: {
  pid: number;
  inspectorPort: number;
  signal: AbortSignal;
}): Promise<CDP.Client> {
  const verifyOrThrow = async (client: CDP.Client): Promise<CDP.Client> => {
    const actualPid = await readTargetPid(client, signal);
    if (actualPid !== undefined && actualPid !== pid) {
      await client.close().catch(() => {});
      throw new InspectorConflictError(inspectorPort, pid, actualPid);
    }
    return client;
  };

  const existing = await tryConnectCdp({ port: inspectorPort, signal });
  if (existing) {
    return verifyOrThrow(existing);
  }

  try {
    process.kill(pid, 'SIGUSR1');
  } catch (error) {
    // ESRCH (no such process) and EPERM (wrong user) are the common
    // failure modes here. Let the CDP connect surface the user-facing
    // error so the chain has one consistent shape.
    void error;
  }
  return verifyOrThrow(await connectCdp({ port: inspectorPort, signal }));
}

/**
 * Wait for either the abort signal to fire OR the spawned target to
 * reach its "Waiting for the debugger to disconnect" pause, whichever
 * comes first. Returns immediately if the signal is already aborted.
 */
async function waitForTermination({
  abortSignal,
  spawnedExitImminent,
}: {
  abortSignal: AbortSignal;
  spawnedExitImminent?: Promise<void>;
}): Promise<void> {
  if (abortSignal.aborted) {
    return;
  }
  const abortPromise = new Promise<void>((resolve) => {
    abortSignal.addEventListener('abort', () => resolve(), { once: true });
  });
  await Promise.race([abortPromise, ...(spawnedExitImminent ? [spawnedExitImminent] : [])]);
}
