import { describe, expect, it } from 'vitest';
import { planEmit } from '@noemata/frames/shared/effects/emit_plan.ts';
import { TelemetryInstructions } from './telemetry_instructions.ts';

function children(body = 'hello 🌍') {
  return planEmit({ log: { body: { literal: body } } }).children;
}

describe('telemetry instructions', () => {
  it('shares equivalent instructions and reuses decoded children across messages', () => {
    const publisher = new TelemetryInstructions();
    const receiver = new TelemetryInstructions();
    const original = children();
    const first = publisher.publish(original);
    const equivalent = publisher.publish(children());
    const decoded = receiver.read(structuredClone(first));
    expect(first.buffer).toBeInstanceOf(SharedArrayBuffer);
    expect(publisher.publish(original)).toBe(first);
    expect(equivalent).toBe(first);
    expect(receiver.read(structuredClone(equivalent))).toBe(decoded);
    expect(decoded).toEqual(original);
    expect(Object.isFrozen(decoded[0])).toBe(true);
    expect(publisher.publish(children('changed')).instructions_id).not.toBe(first.instructions_id);
  });

  it('recovers evicted instructions and works in a replacement worker', () => {
    const publisher = new TelemetryInstructions();
    const receiver = new TelemetryInstructions({ max: 1, maxBytes: 1024 * 1024 });
    const first = publisher.publish(children('first'));
    const initial = receiver.read(structuredClone(first));
    receiver.read(structuredClone(publisher.publish(children('second'))));
    const recovered = receiver.read(structuredClone(first));
    expect(recovered).toEqual(initial);
    expect(recovered).not.toBe(initial);
    expect(new TelemetryInstructions().read(structuredClone(first))).toEqual(initial);
  });

  it('does not retain oversized decoded entries', () => {
    const publisher = new TelemetryInstructions();
    const receiver = new TelemetryInstructions({ max: 1, maxBytes: 1 });
    const handle = publisher.publish(children());
    expect(receiver.read(handle)).toEqual(children());
    expect(receiver.read(handle)).not.toBe(receiver.read(handle));
  });

  it('snapshots mutable instructions on every publication', () => {
    const publisher = new TelemetryInstructions();
    const mutable = structuredClone(children());
    const first = publisher.publish(mutable);
    const child = mutable[0]!;
    if (!('log' in child)) {
      throw new Error('Expected a log');
    }
    child.log.body = { literal: 'changed' };
    const second = publisher.publish(mutable);
    expect(first.instructions_id).not.toBe(second.instructions_id);
    expect(publisher.read(first)).toEqual(children());
    expect(publisher.read(second)).toEqual(children('changed'));
  });

  it('owns and freezes lookup values without freezing authored props', () => {
    const values = { healthy: 'ok' };
    const original = planEmit({
      log: { body: { lookup: { column: 'status', values, fallback: 'unknown' } } },
    }).children;
    values.healthy = 'changed';
    const first = new TelemetryInstructions().publish(original);
    expect(new TelemetryInstructions().read(first)[0]).toMatchObject({
      log: { body: { lookup: { values: { healthy: 'ok' } } } },
    });
  });
});
