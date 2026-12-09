import type { ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { READY_SENTINEL } from '@noemata/app-bootstrap/ready_signal.ts';

/** Waits for the service readiness sentinel and returns elapsed startup milliseconds. */
export async function waitForStartupReady(
  logPath: string,
  child: ChildProcess,
  timeoutMs: number,
  start: bigint,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) {
      throw new Error(
        `Server exited before "${READY_SENTINEL}". Tail of log:\n${readTail(logPath)}`,
      );
    }
    if (readTail(logPath).includes(READY_SENTINEL)) {
      return Number((process.hrtime.bigint() - start) / 1_000_000n);
    }
    await delay(25);
  }
  child.kill('SIGTERM');
  throw new Error(`Server did not log "${READY_SENTINEL}" within ${timeoutMs} ms`);
}

function readTail(filePath: string, bytes = 4096): string {
  try {
    const buf = readFileSync(filePath);
    return buf.subarray(Math.max(0, buf.length - bytes)).toString('utf8');
  } catch {
    return '';
  }
}
