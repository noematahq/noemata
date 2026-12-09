import { describe, expect, test } from 'vitest';
import { CountedExecutions } from './counted_executions.ts';

/** Resolves after a zero-delay timer, which fires later than any microtask queued before it. */
function timer(): Promise<'timer'> {
  return new Promise((resolve) => setTimeout(() => resolve('timer'), 0));
}

describe('CountedExecutions', () => {
  test('is idle before a timer fires when no execution is in flight', async () => {
    const executions = new CountedExecutions();
    const first = await Promise.race([executions.idle().then(() => 'idle'), timer()]);
    expect(first).toBe('idle');
  });

  test('waits for an execution that is in flight', async () => {
    const executions = new CountedExecutions();
    const end = executions.begin();
    let idle = false;
    const waiting = executions.idle().then(() => {
      idle = true;
    });
    await timer();
    const before = idle;
    end();
    await waiting;
    expect({ before, after: idle }).toEqual({ before: false, after: true });
  });

  test('stays busy when an ending execution starts the next one in the same call stack', async () => {
    const executions = new CountedExecutions();
    const endFirst = executions.begin();
    let idle = false;
    const waiting = executions.idle().then(() => {
      idle = true;
    });
    endFirst();
    const endSecond = executions.begin();
    await timer();
    const before = idle;
    endSecond();
    await waiting;
    expect({ before, after: idle }).toEqual({ before: false, after: true });
  });

  test('counts an execution once when its end function is called twice', async () => {
    const executions = new CountedExecutions();
    const endFirst = executions.begin();
    const endSecond = executions.begin();
    endFirst();
    endFirst();
    let idle = false;
    const waiting = executions.idle().then(() => {
      idle = true;
    });
    await timer();
    const before = idle;
    endSecond();
    await waiting;
    expect({ before, after: idle }).toEqual({ before: false, after: true });
  });
});
