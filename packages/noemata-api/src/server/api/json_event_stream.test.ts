import { text } from 'node:stream/consumers';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createJSONEventStream } from './json_event_stream.ts';

type Event = { step: number } | { failed: string };

describe('createJSONEventStream', () => {
  let connection: AbortController;
  beforeEach(() => {
    connection = new AbortController();
  });
  afterEach(() => {
    connection.abort();
  });

  const failed = (error: unknown): Event => ({ failed: (error as Error).message });

  it('sends the written events and ends when the work settles', async () => {
    const stream = createJSONEventStream<Event>({
      signal: connection.signal,
      run: async (write) => {
        write({ step: 1 });
        write({ step: 2 });
      },
      failed,
    });
    expect(await text(stream)).toBe(': connected\n\ndata: {"step":1}\n\ndata: {"step":2}\n\n');
  });

  it('ends with the failure event when the work rejects', async () => {
    const stream = createJSONEventStream<Event>({
      signal: connection.signal,
      run: async (write) => {
        write({ step: 1 });
        throw new Error('stale');
      },
      failed,
    });
    expect(await text(stream)).toBe(
      ': connected\n\ndata: {"step":1}\n\ndata: {"failed":"stale"}\n\n',
    );
  });

  it('ends when the signal aborts and drops the events written afterwards', async () => {
    const work = Promise.withResolvers<void>();
    const written: string[] = [];
    const stream = createJSONEventStream<Event>({
      signal: connection.signal,
      run: async (write) => {
        write({ step: 1 });
        await work.promise;
        write({ step: 2 });
        written.push('after the abort');
        throw new Error('ignored');
      },
      failed,
    });
    connection.abort();
    expect(await text(stream)).toBe(': connected\n\ndata: {"step":1}\n\n');
    work.resolve();
    await expect.poll(() => written).toEqual(['after the abort']);
  });
});
