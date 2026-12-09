import { deserialize, serialize } from 'node:v8';
import { LRUCache } from 'lru-cache';
import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';
import type { EmitChildPlan } from '@noemata/frames/shared/effects/emit_plan.ts';
import {
  freezeEmitChildren,
  isImmutableEmitChildren,
} from '@noemata/frames/shared/effects/immutable_emit_children.ts';

/** Every submission carries its immutable bytes, including after eviction or worker replacement. */
export interface TelemetryInstructionsHandle {
  readonly instructions_id: string;
  readonly buffer: SharedArrayBuffer;
}

interface Instructions {
  handle: TelemetryInstructionsHandle;
  children: readonly EmitChildPlan[];
}

/** Bounded structural reuse; immutable planner owners also retain their own published handle. */
export class TelemetryInstructions {
  readonly #owners = new WeakMap<readonly EmitChildPlan[], TelemetryInstructionsHandle>();
  readonly #entries: LRUCache<string, Instructions>;

  constructor(options = { max: 256, maxBytes: 8 * 1024 * 1024 }) {
    this.#entries = new LRUCache({ max: options.max, maxSize: options.maxBytes });
  }

  publish(children: readonly EmitChildPlan[]): TelemetryInstructionsHandle {
    const owned = this.#owners.get(children);
    if (owned !== undefined) {
      return owned;
    }
    const bytes = serialize(children);
    const id = `telemetry-v1:${hashBytes128(bytes, 0, bytes.byteLength)}`;
    let entry = this.#entries.get(id);
    if (entry === undefined) {
      const buffer = new SharedArrayBuffer(bytes.byteLength);
      new Uint8Array(buffer).set(bytes);
      entry = {
        handle: Object.freeze({ instructions_id: id, buffer }),
        children: isImmutableEmitChildren(children)
          ? children
          : freezeEmitChildren(deserialize(bytes) as EmitChildPlan[]),
      };
      this.#entries.set(id, entry, { size: bytes.byteLength });
    }
    if (isImmutableEmitChildren(children)) {
      this.#owners.set(children, entry.handle);
    }
    return entry.handle;
  }

  read(handle: TelemetryInstructionsHandle): readonly EmitChildPlan[] {
    let entry = this.#entries.get(handle.instructions_id);
    if (entry === undefined) {
      entry = {
        handle,
        children: freezeEmitChildren(deserialize(Buffer.from(handle.buffer)) as EmitChildPlan[]),
      };
      this.#entries.set(handle.instructions_id, entry, { size: handle.buffer.byteLength });
    }
    return entry.children;
  }
}

export const telemetryInstructions = new TelemetryInstructions();
