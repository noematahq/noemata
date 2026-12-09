import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitProps,
  ComposedEmitValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { EmitValue } from '@noemata/frames-schema/effects/emit_schema.ts';
import type { IdentityChangeDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import { andWhere } from '../../effects/emit_plan.ts';
import type { WorkflowFrame } from '../../effects/trigger_context.ts';
import { ALERT_TRANSITION_COLUMNS } from './alert_columns.ts';
import { ALERT_TRANSITION_ROW, alertEmitProps } from './alert_emit.ts';
import {
  detectionEmits,
  markDetectionEmits,
  type DetectionEmits,
} from './detection_emit_projection.ts';
import { DetectionEmitProps } from './detection_emit_props.ts';
import { detectionEmitSource } from './detection_emit_source.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import type { DetectionGroupIdentity } from './detection_record.ts';
import type { ObservedRoute } from './observed_route.ts';
import { layerDetectionEmit } from './detection_emit_layering.ts';
import { prepareDetectionEmit } from './prepare_detection_emit.ts';
import type { NotNullRowPredicate } from './not_null_row_predicate.ts';

/**
 * The emit site of an alert record or metric emit. The records read the
 * workflow ref from the run.
 */
export interface AlertEmitSite {
  readonly kind: DetectionKind;
  /** The columns of the machine's rows the emits read, in order. */
  readonly columns: readonly string[];
  /** The identity of the detection's public group-by. */
  readonly identity: DetectionGroupIdentity;
  /** The route the records name, resolved against the host view, or `null`. */
  readonly observedRoute: ObservedRoute | null;
}

/** Decorates and emits alert records after the state machine settles. */
export interface AlertRecordNodeProps {
  emit: ComposedEmitProps;
  emissionIndex: number;
  body: ComposedEmitValue | null;
  attributes: Record<string, ComposedEmitValue> | null;
  resourceAttributes: Record<string, EmitValue> | null;
  persistent: boolean;
  recommend?: RecommendationDefinition;
  change?: IdentityChangeDefinition;
}

/** Alert metrics, such as the default `noemata.alert.level` gauge, over the settled alert rows. */
export interface AlertMetricNodeProps {
  emit: ComposedEmitProps;
  attributes: Record<string, EmitValue> | null;
  resourceAttributes: Record<string, EmitValue> | null;
  recommend: RecommendationDefinition | null;
  change: IdentityChangeDefinition | null;
  /** Record time; the detector's finding time when `null`. */
  time: ComposedEmitValue | null;
}

/** One emit of `@expr/alert_record`: its label and its projection over the emit source. */
export interface AlertRecordEmit {
  /** Names the emit's compile. */
  label: string;
  /** Over the machine's transitions for records, and over its output for metrics. */
  emits: DetectionEmits;
  /**
   * The predicate that every row the emit records satisfies. The emit runs
   * only when a row of its table may satisfy the predicate. `null` for the
   * metric emit, which records every row of the machine's output.
   */
  rows: NotNullRowPredicate | null;
}

/** Marks the emits and row predicate of `emit`. */
function markAlertRecordEmit(
  { emits, rows }: MarkedFields<AlertRecordEmit, { label: 'skip'; emits: 'mark'; rows: 'mark' }>,
  mark: InternedMark,
): void {
  markDetectionEmits(emits, mark);
  if (rows !== null) {
    mark.holder(rows);
  }
}

/** The emit props of the transition record emit `record` for the emit site `input`. */
function alertRecordEmitProps(
  build: QueryBuilder,
  record: AlertRecordNodeProps,
  input: Omit<AlertEmitSite, 'columns'>,
): DetectionEmitProps {
  const { emit, emissionIndex, ...props } = record;
  const { kind, identity, observedRoute } = input;
  return new DetectionEmitProps([record, identity], (columns) => {
    const defaults = alertEmitProps(build, {
      ...props,
      kind,
      identity,
      columns,
      observedRoute,
    });
    if (!('log' in defaults)) {
      throw new TypeError('Alert record defaults must describe a log.');
    }
    let childIndex = 0;
    return [
      layerDetectionEmit({
        emit,
        detection: {
          ...(props.resourceAttributes !== null && {
            resource_attributes: props.resourceAttributes,
          }),
        },
        selected: {},
        series: {},
        logDefaults: (authored) => ({
          ...defaults.log,
          ...authored,
          id: authored.id ?? {
            expression: build.sha256Hex(
              build.call('concat', [
                build.ident(ALERT_TRANSITION_COLUMNS.eventId),
                build.string(`:${emissionIndex}:${childIndex++}`),
              ]),
            ),
          },
          where: andWhere(build, ALERT_TRANSITION_ROW.node, authored.where),
          attributes: { ...defaults.log.attributes, ...authored.attributes },
          ...((defaults.log.resource_attributes !== undefined ||
            authored.resource_attributes !== undefined) && {
            resource_attributes: {
              ...defaults.log.resource_attributes,
              ...authored.resource_attributes,
            },
          }),
        }),
      }),
    ];
  });
}

/**
 * The transition record emit of `record` over the machine's transition
 * rows, whose columns are `input.columns`. A detection instance builds it
 * when it is constructed. `kept` is whether the detect step keeps that
 * instance node across runs (`detectionEmits`).
 */
export function alertRecordEmit(
  build: QueryBuilder,
  record: AlertRecordNodeProps,
  input: AlertEmitSite,
  kept: boolean,
): AlertRecordEmit {
  return {
    label: `alert:emit:${record.emissionIndex}`,
    emits: detectionEmits(
      build,
      detectionEmitSource(build, input.kind, true, input.columns),
      alertRecordEmitProps(build, record, input),
      kept,
    ),
    rows: ALERT_TRANSITION_ROW,
  };
}

/**
 * The emit props of the alert metric emit `metrics` for the emit site
 * `input`. A detection whose settled emits read the machine's output adds
 * them to its settled emits; see {@link alertMetricEmit} otherwise.
 */
export function alertMetricEmitProps(
  build: QueryBuilder,
  metrics: AlertMetricNodeProps,
  input: Omit<AlertEmitSite, 'columns'>,
): DetectionEmitProps {
  return new DetectionEmitProps([metrics, input.identity], (columns) => [
    prepareDetectionEmit(build, {
      kind: input.kind,
      detection: {
        ...(metrics.attributes !== null && { attributes: metrics.attributes }),
        ...(metrics.resourceAttributes !== null && {
          resource_attributes: metrics.resourceAttributes,
        }),
        ...(metrics.recommend !== null && { recommend: metrics.recommend }),
      },
      alerting: true,
      detectorMetrics: false,
      emit: metrics.emit,
      columns,
      identity: input.identity,
      observedRoute: input.observedRoute,
      ...(metrics.change !== null && { change: metrics.change }),
      ...(metrics.time !== null && { time: metrics.time }),
    }),
  ]);
}

/**
 * The alert metric emit of `metrics` over the machine's output rows, whose
 * columns are `input.columns`. A detection instance builds it when it is
 * constructed. `kept` is whether the detect step keeps that instance node
 * across runs (`detectionEmits`).
 */
export function alertMetricEmit(
  build: QueryBuilder,
  metrics: AlertMetricNodeProps,
  input: AlertEmitSite,
  kept: boolean,
): AlertRecordEmit {
  return {
    label: 'alert:metrics',
    emits: detectionEmits(
      build,
      detectionEmitSource(build, input.kind, true, input.columns),
      alertMetricEmitProps(build, metrics, input),
      kept,
    ),
    rows: null,
  };
}

/** Transition log records and alert metrics for `@expr/alert_record`. */
export interface AlertRecordProps {
  records: readonly AlertRecordEmit[];
  metrics: AlertRecordEmit | null;
  /**
   * The frame stamped on the records instead of the run's. A retirement run
   * has no view, so it passes the frame stored in the retirement context;
   * `null` stamps the run's frame.
   */
  workflowFrame: WorkflowFrame | null;
}

/** Passes the record emits and the metric emit of `props` to `mark`. The workflow frame holds two strings. */
export function markAlertRecordProps(
  {
    records,
    metrics,
  }: MarkedFields<AlertRecordProps, { records: 'mark'; metrics: 'mark'; workflowFrame: 'skip' }>,
  mark: InternedMark,
): void {
  for (const record of records) {
    markAlertRecordEmit(record, mark);
  }
  if (metrics !== null) {
    markAlertRecordEmit(metrics, mark);
  }
}
