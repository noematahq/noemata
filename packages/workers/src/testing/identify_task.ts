import { isMainThread, threadId } from 'node:worker_threads';
import { setTimeout } from 'node:timers/promises';

/** The handler behind the `identify` worker task, for a test's inline path. */
export async function identifyTask(input: { delay: number; fail?: boolean }) {
  await setTimeout(input.delay);
  if (input.fail) {
    throw new Error('task failed');
  }
  return { isMainThread, threadId };
}
