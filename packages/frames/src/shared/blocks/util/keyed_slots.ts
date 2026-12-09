import type { Observable } from 'rxjs';
import type { ExpressionEnvironment } from '../runtime/expressions/expression_environment.ts';
import {
  ExpressionSlot,
  type ExpressionSlotValue,
} from '../runtime/expressions/expression_slot.ts';

/**
 * Creates child expression slots on demand, one per key. Evaluating a key
 * again in the same environment reuses its slot; another environment replaces
 * the slot. {@link dispose} disposes all slots.
 */
export class KeyedSlots {
  private readonly env: ExpressionEnvironment;
  /** The slot of each key; null-prototype, so any key is safe. */
  private slots: Record<string, KeyedSlot> = Object.create(null);

  constructor(env: ExpressionEnvironment) {
    this.env = env;
  }

  /**
   * Evaluates `value` in the slot of `key` and returns the slot's output.
   *
   * @throws ExpressionError when the instance throws while receiving its input.
   */
  evaluate<T>(
    key: string,
    value: ExpressionSlotValue<T>,
    env: ExpressionEnvironment = this.env,
  ): Observable<T> {
    let slot = this.slots[key];
    if (slot === undefined || slot.environment !== env) {
      slot?.dispose();
      slot = new KeyedSlot(env);
      this.slots[key] = slot;
    }
    slot.set(value);
    return slot.output$ as Observable<T>;
  }

  /** Disposes every slot. */
  dispose(): void {
    for (const key in this.slots) {
      this.slots[key].dispose();
    }
    this.slots = Object.create(null);
  }
}

/** An {@link ExpressionSlot} that records the environment it evaluates in. */
class KeyedSlot extends ExpressionSlot {
  readonly environment: ExpressionEnvironment;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.environment = env;
  }
}
