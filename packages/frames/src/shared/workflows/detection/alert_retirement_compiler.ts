import { combineLatest, shareReplay, switchMap } from 'rxjs';
import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type { QueryDialect } from '@noemata/sql/query_dialect.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type { OperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import { FrameRuntimeContext } from '../../blocks/runtime/db_runtime_context.ts';
import { optionalContextValue$ } from '../../blocks/runtime/context/optional_context_value.ts';
import type { ExpressionEnvironment } from '../../blocks/runtime/expressions/expression_environment.ts';
import { ExpressionInstance } from '../../blocks/runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../blocks/runtime/expressions/expression_slot.ts';
import { SwitchedOutput } from '../../blocks/runtime/expressions/switched_output.ts';
import { oneEmission } from '../../blocks/util/one_emission.ts';
import { triggerContextValue$ } from '../../effects/trigger_context_value.ts';
import type { RetainedAlertDetection } from './alert_compiler.ts';
import type { AlertRetirementNodeProps } from './alert_retirement.ts';
import {
  burnRateRetainedAlert,
  disappearsRetainedAlert,
  retirementStages,
  thresholdRetainedAlert,
} from './detection_instance_node.ts';
import type { ObservedRoute } from './observed_route.ts';
import {
  burnRateDetectionNode,
  identityDetectionNode,
  thresholdDetectionNode,
} from './detection_node.ts';

/**
 * Runs alert stages from the stored detection over the stored evaluation.
 * Each firing instance takes a `retired` transition with the supplied reason.
 */
class AlertRetirementExpression extends ExpressionInstance<
  OperableExpressionInput<AlertRetirementNodeProps>,
  unknown
> {
  readonly output$ = new SwitchedOutput<unknown>(this.env.owner);
  private readonly retirement: ExpressionSlot;
  private input: OperableExpressionInput<AlertRetirementNodeProps> | null = null;

  constructor(env: ExpressionEnvironment) {
    super(env);
    this.retirement = new ExpressionSlot(env);
  }

  next(input: OperableExpressionInput<AlertRetirementNodeProps>): void {
    if (input === this.input) {
      return;
    }
    this.input = input;
    const { from, props } = normalizeOperableExpressionInput<AlertRetirementNodeProps>(input);
    this.output$.next(
      combineLatest([
        optionalContextValue$(FrameRuntimeContext, this.env.context),
        triggerContextValue$('@expr/alert_retirement', this.env.context),
      ]).pipe(
        oneEmission('@expr/alert_retirement: the frame runtime and trigger'),
        switchMap(([frameRuntime, trigger]) => {
          if (frameRuntime === undefined) {
            throw new DetectionConfigError('A detection requires a frame runtime.');
          }
          const { detection, observedRoute, aggregateScalars, workflowFrame } = props.context;
          const pipelineType: string = '@expr/pipeline';
          // A retirement lowers the stored detection, a document, when it runs.
          // No workflow node owns it, so the nodes are uncached and the run drops them.
          const build: QueryBuilder = q.uncached;
          const { alert, emits } = retainedAlert(
            build,
            detection,
            frameRuntime.engine.queryDialect,
            observedRoute,
            aggregateScalars,
          );
          this.retirement.set({
            [pipelineType]: [
              from,
              ...retirementStages(build, alert, emits, {
                stepIndex: trigger.stepIndex,
                reason: props.reason,
                workflowFrame,
              }),
            ],
          } as Expression);
          return this.retirement.output$;
        }),
        shareReplay({ bufferSize: 1, refCount: false }),
      ),
    );
  }

  dispose(): void {
    this.retirement.dispose();
    this.output$.complete();
  }
}

/** The alert and emits of a retained detection on `observedRoute`. */
function retainedAlert(
  build: QueryBuilder,
  detection: RetainedAlertDetection,
  dialect: QueryDialect,
  observedRoute: ObservedRoute | null,
  aggregateScalars: readonly string[],
) {
  // The stored detection has no definition node, so retirement lowers it here.
  const retained =
    'threshold' in detection
      ? thresholdRetainedAlert(
          build,
          detection.threshold,
          thresholdDetectionNode(build, detection.threshold),
          dialect,
          observedRoute,
          aggregateScalars,
        )
      : 'disappears' in detection
        ? disappearsRetainedAlert(
            build,
            detection.disappears,
            identityDetectionNode(build, 'disappears', detection.disappears),
            dialect,
            observedRoute,
            aggregateScalars,
          )
        : burnRateRetainedAlert(
            build,
            detection.burn_rate,
            burnRateDetectionNode(build, detection.burn_rate),
            dialect,
            observedRoute,
            aggregateScalars,
          );
  if (retained === null) {
    throw new TypeError('A retirement context stores a detection without an alert definition.');
  }
  return retained;
}

export default AlertRetirementExpression;
