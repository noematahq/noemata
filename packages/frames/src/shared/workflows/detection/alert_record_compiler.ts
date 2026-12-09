import type { Observable } from 'rxjs';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Timerange } from '@noemata/std/timerange/timerange_types.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import { TimerangeContext } from '../../blocks/runtime/timerange_context.ts';
import { runEffect } from '../../effects/run_effect.ts';
import { reportEmitFailure } from '../../effects/report_emit_failure.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import {
  constantSource,
  type SourceInput,
} from '../../blocks/runtime/expressions/expression_source.ts';
import { Stages } from '../../blocks/runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { triggerContextValue$ } from '../../effects/trigger_context_value.ts';
import { TriggerContext, type TriggerContextValue } from '../../effects/trigger_context.ts';
import type { ContextKeyLike } from '../../blocks/runtime/context/context_key.ts';
import { ScopeOverlay } from '../../blocks/runtime/context/scope_overlay.ts';
import { KeyedSlots } from '../../blocks/util/keyed_slots.ts';
import { emitDetection } from './emit_detection.ts';
import { detectionEmitsOver } from './detection_emit_projection.ts';
import { expectAlertResult, type AlertNodeResult } from './alert_compiler.ts';
import type { AlertRecordEmit, AlertRecordProps } from './alert_record_emit.ts';

/** Emits transition records and alert metrics, then returns the machine result for state staging. */
class AlertRecordExpression extends ExpressionInstance<
  OperableExpressionInput<AlertRecordProps>,
  unknown
> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly from: ExpressionSlot;
  private readonly emits: KeyedSlots;
  private readonly stages: Stages;
  private input: OperableExpressionInput<AlertRecordProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.from = new ExpressionSlot(env);
    this.emits = new KeyedSlots(env);
    this.stages = new Stages(env);
  }

  next(input: OperableExpressionInput<AlertRecordProps>): void {
    if (input === this.input) {
      return;
    }
    const { from, props } = normalizeOperableExpressionInput<AlertRecordProps>(input);
    this.from.set(from);
    this.input = input;
    this.output$.next(
      this.stages.switchMap(
        [
          this.from,
          triggerContextValue$('@expr/alert_record', this.env.context),
          optionalContextValue$(TimerangeContext, this.env.context),
        ],
        (value, trigger, timerange) => this.record(props, value, trigger, timerange),
        { guard: oneEmission('@expr/alert_record: input'), share: 'retain' },
      ),
    );
  }

  dispose(): void {
    this.from.dispose();
    this.emits.dispose();
    this.stages.dispose();
    this.output$.complete();
  }

  private record(
    props: AlertRecordProps,
    value: unknown,
    trigger: TriggerContextValue,
    timerange: Timerange | undefined,
  ): SourceInput<AlertNodeResult> {
    const settled = expectAlertResult(value);
    const result = {
      ...settled,
      retirement: {
        ...settled.retirement,
        workflowFrame: props.workflowFrame ?? trigger.workflowFrame,
      },
    };
    const metrics = props.metrics;
    if (props.records.length === 0 && metrics === null) {
      return constantSource(result);
    }
    const emitEnv =
      props.workflowFrame === null
        ? this.env
        : this.env.withContext(
            new ScopeOverlay(
              this.env.context,
              new Map<ContextKeyLike, Observable<unknown>>([
                [
                  TriggerContext,
                  constantSource<TriggerContextValue>({
                    ...trigger,
                    workflowFrame: props.workflowFrame,
                  }),
                ],
              ]),
            ),
          );
    const emit = (record: AlertRecordEmit, table: Table, label: string) =>
      runEffect(
        this.stages,
        () => {
          const emits = detectionEmitsOver(record.emits, table);
          if (record.rows !== null && !record.rows.mayHoldIn(table)) {
            return constantSource(undefined);
          }
          const [prepared] = emits.prepared;
          return emitDetection(this.stages, {
            evaluate: (label, expression) => this.emits.evaluate(label, expression, emitEnv),
            label: record.label,
            prepared: prepared!,
            table,
            trigger:
              props.workflowFrame === null
                ? trigger
                : { ...trigger, workflowFrame: props.workflowFrame },
            timerange,
          });
        },
        {
          label,
          signal: trigger.signal,
          failure: { report: () => reportEmitFailure(trigger) },
        },
      );
    return this.stages.map<void, AlertNodeResult>(
      [
        ...props.records.map((record) =>
          emit(record, result.transitions, '@expr/alert_record: emit'),
        ),
        ...(metrics === null ? [] : [emit(metrics, result.output, '@expr/alert_record: metrics')]),
      ],
      () => result,
    );
  }
}

export { AlertRecordExpression as alertRecordCompiler };
