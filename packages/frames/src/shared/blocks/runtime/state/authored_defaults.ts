import { sameJsonValue } from '@noemata/std/same_json_value.ts';
import type { ExpressionEnvironment } from '../expressions/expression_environment.ts';
import { ExpressionSlot, type ExpressionSlotValue } from '../expressions/expression_slot.ts';
import { LatestValue } from '../../util/latest_value.ts';

/** Marks defaults that have not been set. */
const UNSET: unique symbol = Symbol('unset');

/**
 * Evaluates a state expression's authored `defaults` and retains their latest
 * value.
 */
export class AuthoredDefaults {
  private readonly env: ExpressionEnvironment;
  private slot: ExpressionSlot<unknown>;
  private readonly latest = new LatestValue<unknown>(null);
  /** The definition passed to the latest {@link set}. */
  private definition: unknown = UNSET;

  constructor(env: ExpressionEnvironment) {
    this.env = env;
    this.slot = new ExpressionSlot<unknown>(env);
  }

  /**
   * Evaluates `defaults` and reports whether `definition` changed by JSON
   * value. A changed definition uses a new slot. The definition is recorded
   * before evaluation, so a retry after suspension keeps that slot.
   */
  set(defaults: ExpressionSlotValue<unknown>, definition: unknown = defaults): boolean {
    const changed = this.definition !== UNSET && !sameJsonValue(definition, this.definition);
    if (changed) {
      this.slot.dispose();
      this.slot = new ExpressionSlot<unknown>(this.env);
    }
    this.definition = definition;
    this.slot.set(defaults);
    this.latest.observe(this.slot.output$);
    return changed;
  }

  /**
   * Returns the latest value of `defaults`.
   *
   * @throws BlockSuspendSignal while the defaults have no value.
   * @throws The error of the defaults.
   */
  read(): unknown {
    return this.latest.read();
  }

  /** Whether the defaults have a value, so {@link read} does not throw. */
  get isResolved(): boolean {
    return this.latest.isResolved;
  }

  dispose(): void {
    this.latest.dispose();
    this.slot.dispose();
  }
}
