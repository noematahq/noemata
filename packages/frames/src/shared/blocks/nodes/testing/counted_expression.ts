import { defer, type Observable } from 'rxjs';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { ExpressionEnvironment } from '../../runtime/expressions/expression_environment.ts';
import {
  ExpressionInstance,
  type ExpressionInstanceClass,
} from '../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../runtime/expressions/expression_slot.ts';

/** What the instances of a {@link countedExpression} type did. */
export interface CountedLog {
  /** Instances created. */
  created: number;
  /** Subscriptions of an instance's `output$`. */
  subscribed: number;
}

/**
 * `{ '@expr/counted': input }`. The type is registered by tests only, so the
 * schema types omit it; the result is typed `never` so it fits any
 * expressible prop.
 */
export function counted(input: Expression): never {
  return { '@expr/counted': input } as never;
}

/**
 * An expression type whose instances emit the value of their input, which may
 * be an expression, and count their creations and subscriptions in `log`.
 * Register `type` as `@expr/counted` with `createTestEngine` to check whether
 * a block re-creates or re-subscribes a nested expression.
 */
export function countedExpression(): { type: ExpressionInstanceClass; log: CountedLog } {
  const log: CountedLog = { created: 0, subscribed: 0 };
  class CountedExpression extends ExpressionInstance<unknown, unknown> {
    readonly output$: Observable<unknown>;
    private readonly slot: ExpressionSlot<unknown>;

    constructor(env: ExpressionEnvironment) {
      super(env);
      log.created++;
      this.slot = new ExpressionSlot(env);
      this.output$ = defer(() => {
        log.subscribed++;
        return this.slot.output$;
      });
    }

    next(input: unknown): void {
      this.slot.set(input);
    }

    dispose(): void {
      this.slot.dispose();
    }
  }
  return { type: CountedExpression, log };
}
