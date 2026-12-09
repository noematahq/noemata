import type { Observable } from 'rxjs';
import { type Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import { Table } from '@noemata/table/table.ts';
import type { InvocationStep } from '@noemata/frames-schema/effects/template_expression.ts';
import {
  lowerThen,
  type WorkflowBranches,
} from '@noemata/frames-schema/workflows/workflow_then.ts';
import { isInvocationOperator } from '../../effects/invocation_operator.ts';
import type { ContextKeyLike } from '../../blocks/runtime/context/context_key.ts';
import { ScopeOverlay } from '../../blocks/runtime/context/scope_overlay.ts';
import { BlockSuspendSignal } from '../../blocks/runtime/engine_errors.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { constantSource, deferSource } from '../../blocks/runtime/expressions/expression_source.ts';
import type { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { PreviewStop } from '../../effects/preview_stop.ts';
import { TriggerContext, type TriggerContextValue } from '../../effects/trigger_context.ts';
import type { KeyedSlots } from '../../blocks/util/keyed_slots.ts';

/**
 * Run independent follow-ups, isolate their failures, and await every branch.
 * Each branch evaluates in the `then:<name>` slot of `slots`, as a stage of
 * `stages`. Its effects read `trigger` with an idempotency key that ends in the
 * branch name, so each branch presents a distinct key to a receiver.
 */
export function runBranches(
  stages: Stages,
  branches: WorkflowBranches,
  value: unknown,
  source: Expression,
  slots: KeyedSlots,
  env: ExpressionEnvironment,
  trigger: TriggerContextValue,
): Observable<unknown> {
  const entries = Object.entries(branches);
  if (entries.length === 0) {
    return constantSource(value);
  }
  const rows = value instanceof Table ? value.numRows : null;
  return stages.map<null, unknown>(
    entries.map(([name, connection]) => {
      const report = (status: 'preview' | 'completed' | 'failed') =>
        trigger.log({
          level: status === 'failed' ? 'error' : 'info',
          message: `Branch "${name}": ${status}${rows === null ? '' : ` (${rows} input rows)`}.`,
          input: { branch: name, status, rows },
          runId: trigger.runId,
          stepIndex: trigger.stepIndex,
        });
      const branch$ = deferSource(() => {
        trigger.signal.throwIfAborted();
        const expression = lowerThen(connection);
        const bound = isInvocationOperator(expression)
          ? ({
              '@expr/pipeline': { from: source, steps: [expression as InvocationStep] },
            } as Expression)
          : (expression as Expression);
        const branchTrigger: TriggerContextValue = {
          ...trigger,
          idempotencyKey: `${trigger.idempotencyKey}/then:${name}`,
        };
        return slots.evaluate(
          `then:${name}`,
          bound,
          env.withContext(
            new ScopeOverlay(
              env.context,
              new Map<ContextKeyLike, Observable<unknown>>([
                [TriggerContext, constantSource<TriggerContextValue>(branchTrigger)],
              ]),
            ),
          ),
        );
      });
      return stages.map(
        [branch$],
        (): null => {
          report('completed');
          return null;
        },
        {
          guard: oneEmission('then: branch'),
          catchError: (error: unknown) => {
            trigger.signal.throwIfAborted();
            if (BlockSuspendSignal.is(error)) {
              throw error;
            }
            // Provider messages may contain credentials or response data.
            report(PreviewStop.is(error) ? 'preview' : 'failed');
            return null;
          },
        },
      );
    }),
    () => value,
  );
}
