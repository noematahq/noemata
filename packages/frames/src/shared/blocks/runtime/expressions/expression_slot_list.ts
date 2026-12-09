import type { Observable } from 'rxjs';
import type { ExpressionEnvironment } from './expression_environment.ts';
import { ExpressionSlot, type ExpressionSlotValue } from './expression_slot.ts';

/**
 * One {@link ExpressionSlot} per position of a list of values. Each position
 * uses {@link ExpressionSlot.replace}, so a different value at a position
 * starts a fresh instance. Positions past the end of the list are disposed.
 */
export class ExpressionSlotList<T = unknown> {
  private readonly env: ExpressionEnvironment;
  private readonly slots: ExpressionSlot<T>[] = [];
  private outputs: readonly Observable<T>[] = [];

  constructor(env: ExpressionEnvironment) {
    this.env = env;
  }

  /**
   * The `output$` of each position, in order. The array keeps its identity
   * until {@link set} changes the number of positions.
   */
  get outputs$(): readonly Observable<T>[] {
    return this.outputs;
  }

  /**
   * Evaluates `values`, one slot per position. Returns whether
   * {@link outputs$} changed.
   */
  set(values: readonly ExpressionSlotValue<T>[]): boolean {
    const slots = this.slots;
    for (let i = 0; i < values.length; i++) {
      (slots[i] ??= new ExpressionSlot<T>(this.env)).replace(values[i]);
    }
    // `outputs` lags `slots` after a `replace` that threw during a growing `set`.
    if (slots.length === values.length && this.outputs.length === slots.length) {
      return false;
    }
    for (let i = values.length; i < slots.length; i++) {
      slots[i].dispose();
    }
    slots.length = values.length;
    this.outputs = slots.map((slot) => slot.output$);
    return true;
  }

  /** Disposes every slot. */
  dispose(): void {
    for (const slot of this.slots) {
      slot.dispose();
    }
    this.slots.length = 0;
    this.outputs = [];
  }
}
