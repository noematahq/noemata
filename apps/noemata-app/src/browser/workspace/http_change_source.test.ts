import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  BasicTracerProvider,
  InMemorySpanExporter,
  SimpleSpanProcessor,
} from '@opentelemetry/sdk-trace-base';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { HTTPChangeSource } from './http_change_source.ts';

/** A stream that `connect` opened. The test pushes events into it, and ends or fails it. */
interface FakeStream {
  signal: AbortSignal;
  push(event: ChangeStreamEventDTO): void;
  end(): void;
  fail(error: Error): void;
}

function makeSource() {
  const streams: FakeStream[] = [];
  const errors: string[] = [];
  const source = new HTTPChangeSource({
    connect: async (signal) => {
      const queue: ChangeStreamEventDTO[] = [];
      let wake: (() => void) | null = null;
      const state: { outcome: 'open' | 'ended' | Error } = { outcome: 'open' };
      const notify = () => {
        wake?.();
        wake = null;
      };
      signal.addEventListener('abort', () => {
        state.outcome = new DOMException('Aborted', 'AbortError');
        notify();
      });
      streams.push({
        signal,
        push: (event) => {
          queue.push(event);
          notify();
        },
        end: () => {
          state.outcome = 'ended';
          notify();
        },
        fail: (error) => {
          state.outcome = error;
          notify();
        },
      });
      return (async function* () {
        for (;;) {
          const event = queue.shift();
          if (event !== undefined) {
            yield event;
          } else if (state.outcome === 'ended') {
            return;
          } else if (state.outcome instanceof Error) {
            throw state.outcome;
          } else {
            await new Promise<void>((resolve) => {
              wake = resolve;
            });
          }
        }
      })();
    },
    onError: (error) => errors.push(error.message),
  });
  return { source, streams, errors };
}

/** Lets the stream loop and the listeners run. */
const settle = () => vi.advanceTimersByTimeAsync(0);

describe('HTTPChangeSource', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('notifies subscribers of each event of the stream', async () => {
    const { source, streams } = makeSource();
    const listener = vi.fn();
    source.subscribe(listener);
    await settle();

    streams[0]!.push({ ready: { head: 'r1' } });
    streams[0]!.push({ changed: { paths: ['@frames/a.frame.json'] } });
    await settle();
    expect(listener.mock.calls).toEqual([
      [{ ready: { head: 'r1' } }],
      [{ changed: { paths: ['@frames/a.frame.json'] } }],
    ]);
  });

  it('shares one stream across subscribers and aborts it when the last leaves', async () => {
    const { source, streams } = makeSource();
    const a = vi.fn();
    const b = vi.fn();
    const unsubA = source.subscribe(a);
    const unsubB = source.subscribe(b);
    await settle();

    streams[0]!.push({ changed: { paths: ['@frames/a.frame.json'] } });
    await settle();
    unsubA();
    const abortedAfterFirst = streams[0]!.signal.aborted;
    unsubB();

    expect({
      streams: streams.length,
      calls: [a.mock.calls.length, b.mock.calls.length],
      abortedAfterFirst,
      abortedAfterLast: streams[0]!.signal.aborted,
    }).toEqual({ streams: 1, calls: [1, 1], abortedAfterFirst: false, abortedAfterLast: true });
  });

  it('reconnects after a doubling delay, which a connection that stayed open for 30 seconds resets', async () => {
    const { source, streams, errors } = makeSource();
    source.subscribe(() => {});
    await settle();
    /** How many streams were opened `ms` after the last one ended, and 1 ms later. */
    const reconnectsAfter = async (ms: number) => {
      await vi.advanceTimersByTimeAsync(ms - 1);
      const before = streams.length;
      await vi.advanceTimersByTimeAsync(1);
      return [before, streams.length];
    };

    streams[0]!.end();
    const first = await reconnectsAfter(1_000);
    // A stream that closes right after `ready` does not reset the delay.
    streams[1]!.push({ ready: { head: null } });
    await settle();
    streams[1]!.end();
    const second = await reconnectsAfter(2_000);
    await vi.advanceTimersByTimeAsync(30_000);
    streams[2]!.fail(new Error('503 Service unavailable'));
    const third = await reconnectsAfter(1_000);

    expect({ first, second, third, errors }).toEqual({
      first: [1, 2],
      second: [2, 3],
      third: [3, 4],
      errors: ['503 Service unavailable'],
    });
  });

  it('traces each connection until its ready event', async () => {
    const exporter = new InMemorySpanExporter();
    const provider = new BasicTracerProvider({
      spanProcessors: [new SimpleSpanProcessor(exporter)],
    });
    trace.setGlobalTracerProvider(provider);
    try {
      const { source, streams } = makeSource();
      source.subscribe(() => {});
      await settle();

      streams[0]!.push({ ready: { head: null } });
      await settle();
      const atReady = exporter.getFinishedSpans().length;
      streams[0]!.end();
      await vi.advanceTimersByTimeAsync(1_000);
      streams[1]!.end();
      await settle();

      expect({
        atReady,
        spans: exporter.getFinishedSpans().map((span) => [span.name, span.status]),
      }).toEqual({
        atReady: 1,
        spans: [
          ['workspace.change_stream.connect', { code: SpanStatusCode.OK }],
          [
            'workspace.change_stream.connect',
            {
              code: SpanStatusCode.ERROR,
              message: 'The change stream ended before its ready event',
            },
          ],
        ],
      });
    } finally {
      await provider.shutdown();
      trace.disable();
    }
  });

  it('stops reconnecting once the last subscriber leaves', async () => {
    const { source, streams, errors } = makeSource();
    const unsubscribe = source.subscribe(() => {});
    await settle();

    streams[0]!.end();
    unsubscribe();
    await vi.advanceTimersByTimeAsync(60_000);

    expect({ streams: streams.length, errors }).toEqual({ streams: 1, errors: [] });
  });
});
