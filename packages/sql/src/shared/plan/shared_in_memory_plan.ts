import { LRUCache } from 'lru-cache';
import { hashBytes128 } from '@noemata/std/murmur_hash3.ts';
import type { InMemoryQueryPlan } from './query_plan.ts';
import { decodeInMemoryPlanValue, encodeInMemoryPlanValue } from './in_memory_plan_storage.ts';
import { describeInMemoryPlanWork, type InMemoryPlanWork } from './in_memory_plan_work.ts';

/** Immutable executable storage. Every task carries it so cache eviction and worker replacement need no handshake. */
export interface SharedInMemoryPlanHandle {
  /** Hash of the versioned encoded bound plan. */
  readonly plan_id: string;
  readonly buffer: ArrayBufferLike;
}

/**
 * The executor's program types, which the executor's package declares by
 * augmenting this interface with one member, because this package cannot
 * name the executor's classes.
 */
export interface InMemoryInlinePrograms {}

/** The calling thread's program of a plan, of the type the executor's package declares. */
export type InMemoryInlineProgram = InMemoryInlinePrograms[keyof InMemoryInlinePrograms];

/**
 * The binary representation and routing facts of an immutable plan its
 * builder bound to the columns of its inputs, and the calling thread's
 * executor state for it.
 */
export class SharedInMemoryPlan {
  readonly handle: SharedInMemoryPlanHandle;
  readonly work: readonly InMemoryPlanWork[];
  readonly inputs: readonly string[];
  /** Whether the plan only selects input columns, which runs on the calling thread. */
  readonly projects: boolean;
  /**
   * The program that runs the plan on the calling thread, which the inline
   * executor creates on the plan's first inline execution; `null` before it.
   */
  inline: InMemoryInlineProgram | null = null;
  /** Materialized only when this thread executes or inspects the plan. */
  #decoded: InMemoryQueryPlan<number> | undefined;

  constructor(plan: InMemoryQueryPlan<number>, handle: SharedInMemoryPlanHandle) {
    this.work = describeInMemoryPlanWork(plan);
    this.inputs = [...new Set(this.work.map(({ name }) => name))];
    this.projects = this.work.length === 1 && !this.work[0]!.touches_rows;
    this.handle = Object.freeze(handle);
  }

  read(): InMemoryQueryPlan<number> {
    // Only `publishBoundInMemoryPlan` writes this storage.
    return (this.#decoded ??= decodeInMemoryPlanValue(
      this.handle.buffer,
    ) as InMemoryQueryPlan<number>);
  }
}

const INTERNED = new LRUCache<string, SharedInMemoryPlan>({ max: 256, maxSize: 8 * 1024 * 1024 });

/**
 * The bytes of the encoded plans that the table of interned plans holds, at
 * most 8 MiB. A plan that the table evicted is not counted, also while a
 * caller still holds it.
 */
export function boundPlanBufferBytes(): number {
  return INTERNED.calculatedSize;
}

/**
 * Encodes a plan its builder bound to the columns of its inputs into shared
 * storage and returns its {@link SharedInMemoryPlan}, which the executor
 * runs without typing. Plans with equal content return the same object.
 * Only operations the statement planner does not produce (`changes`,
 * `densify`) build these; `plan` must remain immutable.
 */
export function publishBoundInMemoryPlan(plan: InMemoryQueryPlan<number>): SharedInMemoryPlan {
  const buffer = encodeInMemoryPlanValue(plan);
  const plan_id = hashBytes128(new Uint8Array(buffer), 0, buffer.byteLength);
  // Each isolate has fixed shared-memory capabilities; ordinary storage also serves non-isolated browsers.
  const key = `${buffer instanceof ArrayBuffer ? 'ordinary' : 'shared'}:${plan_id}`;
  let shared = INTERNED.get(key);
  if (shared === undefined) {
    shared = new SharedInMemoryPlan(plan, { plan_id, buffer });
    INTERNED.set(key, shared, { size: buffer.byteLength });
  }
  return shared;
}
