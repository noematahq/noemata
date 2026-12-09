import type { Observable } from 'rxjs';
import type { ExpressionEnvironment } from './expression_environment.ts';
import { ExpressionSlot, type ExpressionSlotValue } from './expression_slot.ts';

/**
 * One {@link ExpressionSlot} per key of a record of values. Each key uses
 * {@link ExpressionSlot.replace}, so a different value under a key starts a
 * fresh instance. The slots of removed keys are disposed.
 */
export class ExpressionSlotRecord<T = unknown> {
  private readonly env: ExpressionEnvironment;
  /** The slot of each key; null-prototype, so any authored key is safe. */
  private slots: Record<string, ExpressionSlot<T>> = Object.create(null);
  private outputs: Readonly<Record<string, Observable<T>>> = Object.create(null);
  private keyCount = 0;

  constructor(env: ExpressionEnvironment) {
    this.env = env;
  }

  /**
   * The `output$` of each key. The record keeps its identity until
   * {@link set} changes the set of keys.
   */
  get outputs$(): Readonly<Record<string, Observable<T>>> {
    return this.outputs;
  }

  /**
   * Evaluates `values`, one slot per key. Returns whether the set of keys,
   * and so {@link outputs$}, changed.
   */
  set(values: Readonly<Record<string, ExpressionSlotValue<T>>>): boolean {
    const previous = this.slots;
    let count = 0;
    let added = false;
    try {
      for (const key in values) {
        count++;
        let slot = previous[key];
        if (slot === undefined) {
          slot = new ExpressionSlot<T>(this.env);
          previous[key] = slot;
          added = true;
        }
        slot.replace(values[key]);
      }
    } catch (error) {
      // Slots added before the throw are reconciled by the next `set`.
      this.keyCount = -1;
      throw error;
    }
    if (!added && count === this.keyCount) {
      return false;
    }
    const slots: Record<string, ExpressionSlot<T>> = Object.create(null);
    const outputs: Record<string, Observable<T>> = Object.create(null);
    for (const key in previous) {
      const slot = previous[key];
      if (Object.hasOwn(values, key)) {
        slots[key] = slot;
        outputs[key] = slot.output$;
      } else {
        slot.dispose();
      }
    }
    this.slots = slots;
    this.outputs = outputs;
    this.keyCount = count;
    return true;
  }

  /** Disposes every slot. */
  dispose(): void {
    for (const key in this.slots) {
      this.slots[key].dispose();
    }
    this.slots = Object.create(null);
    this.outputs = Object.create(null);
    this.keyCount = 0;
  }
}
