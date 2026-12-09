import { withNodeTelemetryContext, type NodeTelemetryContext } from '@noemata/telemetry';
import { withAbort } from '@noemata/std/abort.ts';
import type { AbstractExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import type { Registry } from '../registry.ts';
import { CountedExecutions } from './counted_executions.ts';
import { untrackedExecutions } from './execution_tracker.ts';
import { createExpressionEnvironment } from './expression_environment.ts';
import { isPromiseLike } from './expression_source.ts';
import type { ExpressionInstanceClass } from './expression_instance.ts';
import { ExpressionSlot } from './expression_slot.ts';
import { UpdateBatch } from './update_batch.ts';

/** The first value of an evaluated expression, or the error it failed with. */
export type ExpressionEvaluation<T> = { value: T } | { error: unknown };

/**
 * Evaluates `expression` once in an {@link ExpressionSlot} outside a block
 * engine, with `slot.evaluate()`, and disposes the slot before returning.
 *
 * - The slot is set and evaluated with `telemetry` as the active node
 *   telemetry context, which also serves executions that start while no other
 *   node context is active.
 * - Resolves with the first value, or with the error that `set` throws or the
 *   evaluation fails with.
 * - With `waitForIdle`, also waits until no execution the expression started
 *   is in flight.
 * - Rejects with an `AbortError` when `signal` aborts first. `null` means the
 *   evaluation has no lifetime of its own to end it.
 */
export async function evaluateExpression<T = unknown>(options: {
  context: ReadableContext;
  registry: Registry<ExpressionInstanceClass>;
  telemetry: NodeTelemetryContext;
  expression: AbstractExpression;
  signal: AbortSignal | null;
  waitForIdle: boolean;
}): Promise<ExpressionEvaluation<T>> {
  const executions = options.waitForIdle ? new CountedExecutions() : null;
  const slot = new ExpressionSlot<T>(
    createExpressionEnvironment({
      batch: new UpdateBatch(),
      context: options.context,
      registry: options.registry,
      executions: executions ?? untrackedExecutions,
      telemetry: options.telemetry,
    }),
  );
  const settled = (async (): Promise<ExpressionEvaluation<T>> => {
    let outcome: ExpressionEvaluation<T>;
    try {
      const value = withNodeTelemetryContext(options.telemetry, () => {
        slot.set(options.expression);
        return slot.evaluate();
      });
      outcome = { value: isPromiseLike(value) ? await value : value };
    } catch (error) {
      outcome = { error };
    }
    await executions?.idle();
    return outcome;
  })();
  try {
    return await (options.signal === null ? settled : withAbort(settled, options.signal));
  } finally {
    slot.dispose();
  }
}
