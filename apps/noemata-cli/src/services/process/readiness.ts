import fsp from 'node:fs/promises';
import path from 'node:path';
import { READY_SENTINEL } from '@noemata/app-bootstrap/ready_signal.ts';
import type { ProjectPaths } from '../../project/project_paths.ts';
import type { ServiceKind } from '../service_kind.ts';

export { READY_SENTINEL };

/**
 * How a service signals that it is ready for downstream callers.
 *
 * - `sentinel`: the child writes {@link READY_SENTINEL} to stdout when it can
 *   accept callers. Noemata's own processes (the app server) use it, because
 *   they can print the line when they are ready.
 * - `probe`: the parent polls an external predicate, typically an HTTP ping
 *   or a TCP connect on the service's port. Foreign binaries (ClickHouse, the
 *   UI dev server) use it, because their stdout is not under our control.
 */
export type ReadinessCheck = { sentinel: {} } | { probe: () => Promise<boolean> };

/**
 * Marker file the supervisor touches once it has observed the sentinel.
 * Parents poll for this file to know when a detached service is ready.
 */
export function readyFile(paths: ProjectPaths, kind: ServiceKind): string {
  return path.join(paths.runDir, `${kind}.ready`);
}

export async function writeReadyFile(file: string): Promise<void> {
  await fsp.writeFile(file, `${new Date().toISOString()}\n`, 'utf-8');
}

export async function deleteReadyFile(file: string): Promise<void> {
  await fsp.rm(file, { force: true });
}

const DEFAULT_POLL_INTERVAL_MS = 250;

/**
 * Poll {@link predicate} until it returns `true` or `timeoutMs`
 * elapses. Resolves to whether the predicate ever succeeded. An aborted
 * {@link signal} ends the wait promptly (returning `false`) and clears
 * the pending interval timer so it can't keep the event loop alive.
 */
export async function pollUntil(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
  pollIntervalMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (signal?.aborted) {
      return false;
    }
    if (await predicate()) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
    if (await sleepOrAbort(pollIntervalMs, signal)) {
      return false;
    }
  }
}

/**
 * Sleep {@link ms}, resolving to `false` on normal elapse or `true` if
 * {@link signal} aborts first — clearing the timer in that case so it
 * doesn't outlive the wait and pin the event loop.
 */
function sleepOrAbort(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve(true);
      return;
    }
    const onAbort = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve(false);
    }, ms);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Wait for the readiness marker file to appear on disk. Used by the
 * parent (`runServices`) to learn when a detached supervisor has
 * observed its child's sentinel.
 */
export function waitForReadyFile(file: string, timeoutMs: number): Promise<boolean> {
  return pollUntil(
    async () => {
      try {
        await fsp.access(file);
        return true;
      } catch {
        return false;
      }
    },
    timeoutMs,
    DEFAULT_POLL_INTERVAL_MS,
  );
}

/**
 * Run {@link probe} on an interval until it returns `true` or
 * `timeoutMs` elapses. Used for probe-based readiness (CH ping,
 * UI TCP connect) where neither stdout nor a marker file is in play.
 */
export function waitForReadyProbe(
  probe: () => Promise<boolean>,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<boolean> {
  return pollUntil(probe, timeoutMs, DEFAULT_POLL_INTERVAL_MS, signal);
}

/**
 * Stateful per-stream sentinel detector. Buffers a tail across chunk
 * boundaries so a sentinel split across two writes is still matched.
 * Returns `true` the first time {@link READY_SENTINEL} appears as a
 * full line; subsequent calls are idempotent (always return `true`).
 */
export function createReadyDetector(): (chunk: Buffer | string) => boolean {
  let buffer = '';
  let matched = false;
  return (chunk) => {
    if (matched) {
      return true;
    }
    buffer += typeof chunk === 'string' ? chunk : chunk.toString('utf-8');
    // Cap the buffer so a binary-spewing child can't grow it without bound.
    if (buffer.length > 64 * 1024) {
      buffer = buffer.slice(-1024);
    }
    let idx = buffer.indexOf('\n');
    while (idx !== -1) {
      const line = buffer.slice(0, idx);
      buffer = buffer.slice(idx + 1);
      if (line.includes(READY_SENTINEL)) {
        matched = true;
        return true;
      }
      idx = buffer.indexOf('\n');
    }
    return false;
  };
}
