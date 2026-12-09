import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitProps,
  ComposedEmitValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { EmitValue } from '@noemata/frames-schema/effects/emit_schema.ts';
import type { IdentityChangeDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import type { WorkflowFrame } from '../../effects/trigger_context.ts';
import { ALERT_TYPE, type AlertStageProps } from './alert_compiler.ts';
import type { AlertMachine } from './alert_machine.ts';
import type { ResolvedDetectionEmits } from './resolve_alert_emit.ts';
import {
  alertMetricEmit,
  alertRecordEmit,
  type AlertEmitSite,
  type AlertMetricNodeProps,
  type AlertRecordEmit,
  type AlertRecordProps,
} from './alert_record_emit.ts';

/** The internal expression that emits the records of an alert machine's transitions. */
export const ALERT_RECORD_TYPE = '@expr/alert_record';

/** How the records and metrics of an alerting detection decorate the machine's rows. */
export interface AlertDecoration {
  /** The emit site of the records, without the columns, which come from the machine. */
  readonly site: Omit<AlertEmitSite, 'columns'>;
  /** Whether the machine carries state between occurrences. */
  readonly persistent: boolean;
  readonly body: ComposedEmitValue | null;
  readonly attributes: Record<string, EmitValue> | null;
  readonly resourceAttributes: Record<string, EmitValue> | null;
  readonly recommend: RecommendationDefinition | null;
  readonly change: IdentityChangeDefinition | null;
  /** Record time for alert metrics; the detector's finding time when `null`. */
  readonly time: ComposedEmitValue | null;
}

/**
 * The transition record emits of `emits` over `machine`'s transition rows,
 * built when the detection's instance node is constructed.
 */
function alertRecords(
  build: QueryBuilder,
  machine: AlertMachine,
  emits: readonly ComposedEmitProps[],
  decoration: AlertDecoration,
  kept: boolean,
): readonly AlertRecordEmit[] {
  const { persistent, body, attributes, resourceAttributes, recommend, change } = decoration;
  const site = { ...decoration.site, columns: machine.transitionColumns };
  return emits.map((emit, emissionIndex) =>
    alertRecordEmit(
      build,
      {
        emissionIndex,
        persistent,
        ...(recommend !== null && { recommend }),
        ...(change !== null && { change }),
        emit,
        body,
        attributes,
        resourceAttributes,
      },
      site,
      kept,
    ),
  );
}

/** The alert metric props of `emit` under `decoration`. */
export function alertMetrics(
  emit: ComposedEmitProps,
  decoration: AlertDecoration,
): AlertMetricNodeProps {
  const { attributes, resourceAttributes, recommend, change, time } = decoration;
  return { emit, attributes, resourceAttributes, recommend, change, time };
}

/**
 * The `@expr/alert` and `@expr/alert_record` stages of `machine` over the
 * evaluated table: the transition records of `emits`, and, with `metrics:
 * 'records'`, its alert metrics over the output rows. With `'settled'` the
 * detect step emits the metrics with its settled output. `workflowFrame`
 * is the frame a retirement run stamps on the records, or `null`. The emit
 * statements are instance statements when the machine is kept across runs
 * (`AlertMachine.kept`).
 */
export function alertStages(
  build: QueryBuilder,
  machine: AlertMachine,
  emits: Pick<ResolvedDetectionEmits, 'transitionLogEmit' | 'alertMetricEmit'>,
  decoration: AlertDecoration,
  options: {
    persistState: boolean;
    metrics: 'records' | 'settled';
    workflowFrame: WorkflowFrame | null;
  },
): unknown[] {
  const metrics = emits.alertMetricEmit;
  const alert: AlertStageProps = { machine, persistState: options.persistState };
  const records: AlertRecordProps = {
    records: alertRecords(build, machine, emits.transitionLogEmit, decoration, machine.kept),
    metrics:
      options.metrics === 'settled' || metrics === null
        ? null
        : alertMetricEmit(
            build,
            alertMetrics(metrics, decoration),
            { ...decoration.site, columns: machine.outputColumns },
            machine.kept,
          ),
    workflowFrame: options.workflowFrame,
  };
  return [{ [ALERT_TYPE]: alert }, { [ALERT_RECORD_TYPE]: records }];
}
