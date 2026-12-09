import { describe, expect, it, vi } from 'vitest';
import type { ReadableSpan, Span, SpanProcessor } from '@opentelemetry/sdk-trace-base';
import { ROOT_CONTEXT } from '@opentelemetry/api';
import {
  LateBindingSpanProcessor,
  isTelemetryRecording,
  markTelemetryRecording,
} from './late_binding.ts';

function recordingProcessor(): SpanProcessor & { started: string[]; ended: string[] } {
  const started: string[] = [];
  const ended: string[] = [];
  return {
    started,
    ended,
    onStart: (span) => started.push(span.name),
    onEnd: (span) => ended.push(span.name),
    forceFlush: () => Promise.resolve(),
    shutdown: () => Promise.resolve(),
  };
}

const span = (name: string) => ({ name }) as Span & ReadableSpan;

describe('LateBindingSpanProcessor', () => {
  it('fans out to every attached delegate', () => {
    const slot = new LateBindingSpanProcessor();
    const first = recordingProcessor();
    const second = recordingProcessor();
    slot.register(first);
    slot.register(second);

    slot.onStart(span('a'), ROOT_CONTEXT);
    slot.onEnd(span('a'));

    expect([first.started, first.ended, second.started, second.ended]).toEqual([
      ['a'],
      ['a'],
      ['a'],
      ['a'],
    ]);
  });

  it('stops delivering to a delegate once its handle is called, and only that one', () => {
    const slot = new LateBindingSpanProcessor();
    const detached = recordingProcessor();
    const kept = recordingProcessor();
    const detach = slot.register(detached);
    slot.register(kept);

    slot.onEnd(span('before'));
    detach();
    slot.onEnd(span('after'));

    expect([detached.ended, kept.ended]).toEqual([['before'], ['before', 'after']]);
  });

  it('delivers once when the same delegate is registered twice', () => {
    const slot = new LateBindingSpanProcessor();
    const processor = recordingProcessor();
    slot.register(processor);
    slot.register(processor);

    slot.onEnd(span('a'));

    expect(processor.ended).toEqual(['a']);
  });

  it('nothing is delivered while no delegate is attached', () => {
    const slot = new LateBindingSpanProcessor();
    expect(() => {
      slot.onStart(span('a'), ROOT_CONTEXT);
      slot.onEnd(span('a'));
    }).not.toThrow();
  });

  it('flushes attached delegates without shutting them down', async () => {
    const slot = new LateBindingSpanProcessor();
    const processor = {
      ...recordingProcessor(),
      forceFlush: vi.fn(async () => {}),
      shutdown: vi.fn(async () => {}),
    };
    slot.register(processor);

    await slot.shutdown();

    // The delegate's lifetime belongs to whoever registered it — which may
    // already be over — so the slot flushes but never shuts it down.
    expect([processor.forceFlush.mock.calls.length, processor.shutdown.mock.calls.length]).toEqual([
      1, 0,
    ]);
  });
});

describe('isTelemetryRecording', () => {
  it('is false until init says the slots are installed in registered providers', () => {
    // The distinction a consumer needs: attaching a capture always succeeds, so
    // an empty capture means "nothing recorded" and "nothing happened" alike
    // unless this says which.
    expect(isTelemetryRecording()).toBe(false);
    markTelemetryRecording();
    expect(isTelemetryRecording()).toBe(true);
  });
});
