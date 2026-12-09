import { describe, expect, it } from 'vitest';
import { defer } from '@noemata/std/defer.ts';
import type { DBQueryKind } from '@noemata/std/db_work.ts';
import { createRequestLimiter, type RequestLimiter } from './request_limiter.ts';

/** Let admissions and handoffs settle — they resolve through async span wrappers. */
function tick(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

interface Tracked {
  done: Promise<void>;
  finish: () => void;
}

function start(
  limiter: RequestLimiter,
  log: string[],
  name: string,
  kind: DBQueryKind,
  signal: AbortSignal | null = null,
): Tracked {
  const gate = defer<void>();
  const done = limiter.run(
    async () => {
      log.push(`start:${name}`);
      await gate.asPromise();
      log.push(`end:${name}`);
    },
    { signal, work: { kind } },
  );
  return { done, finish: gate.resolve };
}

describe('createRequestLimiter', () => {
  it('admits queued work FIFO regardless of kind', async () => {
    // The single queue across foreground and background kinds is deliberate —
    // see DB_WORK_CLASS_ADMISSION for why no priority ordering exists yet.
    const limiter = createRequestLimiter(1);
    const log: string[] = [];
    const running = start(limiter, log, 'running', 'panel');
    await tick();
    const scheduled = start(limiter, log, 'scheduled', 'workflow');
    await tick();
    const panel = start(limiter, log, 'panel', 'panel');
    await tick();

    expect(log).toEqual(['start:running']);
    running.finish();
    await running.done;
    await tick();
    expect(log).toEqual(['start:running', 'end:running', 'start:scheduled']);
    scheduled.finish();
    await scheduled.done;
    panel.finish();
    await panel.done;
    expect(log).toEqual([
      'start:running',
      'end:running',
      'start:scheduled',
      'end:scheduled',
      'start:panel',
      'end:panel',
    ]);
  });

  it('exempts interactive work from the permit budget', async () => {
    const limiter = createRequestLimiter(1);
    const log: string[] = [];
    const holder = start(limiter, log, 'holder', 'panel');
    await tick();
    const lookup = start(limiter, log, 'lookup', 'autocomplete');
    await tick();
    expect(log).toEqual(['start:holder', 'start:lookup']);
    lookup.finish();
    await lookup.done;
    holder.finish();
    await holder.done;
  });

  it('drops an aborted waiter from the queue', async () => {
    const limiter = createRequestLimiter(1);
    const log: string[] = [];
    const holder = start(limiter, log, 'holder', 'panel');
    await tick();
    const controller = new AbortController();
    const waiter = start(limiter, log, 'waiter', 'workflow', controller.signal);
    await tick();

    controller.abort();
    await expect(waiter.done).rejects.toThrow();
    holder.finish();
    await holder.done;
    await tick();
    // The aborted waiter never dispatched, and its slot was not spent.
    expect(log).toEqual(['start:holder', 'end:holder']);

    const next = start(limiter, log, 'next', 'workflow');
    await tick();
    expect(log).toEqual(['start:holder', 'end:holder', 'start:next']);
    next.finish();
    await next.done;
  });
});
