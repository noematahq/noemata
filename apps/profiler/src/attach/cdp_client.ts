import { setTimeout as delay } from 'node:timers/promises';
import CDP from 'chrome-remote-interface';
import { InspectorAttachError } from '../errors.ts';

const DEFAULT_RETRIES = 50;
const DEFAULT_RETRY_DELAY_MS = 100;

/** CDP interface used by {@link readTargetPid}. */
export interface TargetPidReader {
  Runtime: {
    evaluate(params: {
      expression: string;
      returnByValue: boolean;
    }): Promise<{ result: { value?: unknown } }>;
  };
}

/**
 * Budget for {@link readTargetPid}. A target resuming from
 * `--inspect-wait` has answered by the second attempt on every
 * measurement; the rest of the budget is headroom for a loaded machine,
 * and costs nothing when the first attempt succeeds.
 */
const PID_READ_ATTEMPTS = 5;
const PID_READ_RETRY_DELAY_MS = 20;

/** Connects to the inspector on `port`, retrying until it is available. The caller must close the client. */
export async function connectCdp({
  port,
  retries = DEFAULT_RETRIES,
  retryDelayMs = DEFAULT_RETRY_DELAY_MS,
  signal,
}: {
  port: number;
  retries?: number;
  retryDelayMs?: number;
  signal: AbortSignal;
}): Promise<CDP.Client> {
  let lastError: unknown;
  for (let attempt = 0; attempt < retries; attempt++) {
    if (signal.aborted) {
      throw new InspectorAttachError(port, { cause: signal.reason });
    }
    try {
      return await CDP({ host: '127.0.0.1', port });
    } catch (error) {
      lastError = error;
      await delay(retryDelayMs, undefined, { signal }).catch(() => {});
    }
  }
  throw new InspectorAttachError(port, { cause: lastError });
}

/** Connects once to the inspector on `port`, or returns `undefined` when it is unavailable. */
export async function tryConnectCdp({
  port,
  signal,
}: {
  port: number;
  signal?: AbortSignal;
}): Promise<CDP.Client | undefined> {
  if (signal?.aborted) {
    return undefined;
  }
  try {
    return await CDP({ host: '127.0.0.1', port });
  } catch {
    return undefined;
  }
}

/**
 * Returns the target PID after `--inspect-wait` resumes, or `undefined` if the target closes,
 * the request is cancelled, or no PID arrives within the retry budget.
 */
export async function readTargetPid(
  client: TargetPidReader,
  signal: AbortSignal,
): Promise<number | undefined> {
  for (let attempt = 0; attempt < PID_READ_ATTEMPTS; attempt++) {
    if (signal.aborted) {
      return undefined;
    }
    if (attempt > 0) {
      await delay(PID_READ_RETRY_DELAY_MS, undefined, { signal }).catch(() => {});
    }
    let value: unknown;
    try {
      const { result } = await client.Runtime.evaluate({
        expression: 'process.pid',
        returnByValue: true,
      });
      value = result.value;
    } catch {
      return undefined;
    }
    if (typeof value === 'number') {
      return value;
    }
  }
  return undefined;
}

/**
 * Requests inspector shutdown over CDP and ignores disconnect errors caused by socket teardown.
 * Uses `inspector.close()` if `process._debugEnd()` is unavailable.
 */
export async function closeRemoteInspector(client: CDP.Client): Promise<void> {
  await client.Runtime.evaluate({
    expression:
      "typeof process._debugEnd === 'function' ? process._debugEnd() : require('inspector').close()",
  }).catch(() => {});
}
