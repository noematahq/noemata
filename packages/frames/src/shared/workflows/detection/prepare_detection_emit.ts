import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitKind,
  ComposedEmitProps,
  ComposedEmitValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import { ALERT_LEVEL_SEVERITY } from '@noemata/frames-schema/workflows/records/record_severity.ts';
import type {
  DetectionBase,
  IdentityChangeDefinition,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { andWhere } from '../../effects/emit_plan.ts';
import { observedFrameAttributes, type ObservedRoute } from './observed_route.ts';
import { layerDetectionEmit } from './detection_emit_layering.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import {
  type DetectionGroupIdentity,
  detectionEventName,
  detectionIdentityAttributes,
  detectorAttributes,
  workflowRefValue,
} from './detection_record.ts';
import { recommendationAttributes } from './recommendation_attributes.ts';
import { detectionFindingTime } from './detection_finding_time.ts';
import { CHANGES_COLUMNS } from './changes_evaluation.ts';
import { IDENTITY_COLUMNS } from './identity_evaluation.ts';

/** A disappearance finding's row: the identity missed this occurrence. */
const MISSED = q.cached.binary(
  q.cached.ident(IDENTITY_COLUMNS.misses),
  { equal: {} },
  q.cached.number(1),
);
/** A row that carries a detector measurement. */
const HAS_DATA = q.cached.binary(q.cached.ident('has_data'), { not_equal: {} }, q.cached.number(0));

/** Apply detector conventions to findings and measurement streams after state updates. */
export function prepareDetectionEmit(
  build: QueryBuilder,
  options: {
    kind: DetectionKind;
    detection: Pick<DetectionBase, 'attributes' | 'resource_attributes' | 'recommend'>;
    alerting: boolean;
    detectorMetrics: boolean;
    emit: ComposedEmitProps;
    columns: readonly string[];
    /** The identity of the detection's public group-by columns. */
    identity: DetectionGroupIdentity;
    time?: ComposedEmitValue;
    change?: IdentityChangeDefinition;
    observedRoute: ObservedRoute | null;
  },
): ComposedEmitProps {
  const { detection, kind, columns, identity: groupIdentity } = options;
  const identity = detectionIdentityAttributes(
    kind,
    groupIdentity,
    options.change?.name,
    observedFrameAttributes(build, options.observedRoute, columns),
  );
  const conventions = { ...identity, ...detectorAttributes(build, kind, columns, options.change) };
  const time = options.time ?? detectionFindingTime(kind);
  const prepared = layerDetectionEmit({
    emit: options.emit,
    detection,
    selected: conventions,
    series: identity,
    time,
    logAttributes: (attributes) => recommendationAttributes(detection.recommend, attributes),
    logDefaults: (authored) => ({
      event_name: detectionEventName(kind),
      body: workflowRefValue(`: ${kind}`),
      ...(kind === 'changes' && {
        severity: {
          lookup: {
            column: CHANGES_COLUMNS.severity,
            values: ALERT_LEVEL_SEVERITY,
            fallback: 'info',
          },
        },
      }),
      ...authored,
      ...(kind === 'disappears' &&
        !options.alerting && { where: andWhere(build, MISSED, authored.where) }),
      attributes: { ...authored.attributes, ...conventions },
    }),
  });
  // Resolution and no-data rows contain no new detector measurement.
  if (!options.alerting || !options.detectorMetrics) {
    return prepared;
  }
  const filter = (emit: ComposedEmitKind): ComposedEmitKind => {
    if ('log' in emit) {
      return emit;
    }
    const key =
      'metric_gauge' in emit
        ? 'metric_gauge'
        : 'metric_sum' in emit
          ? 'metric_sum'
          : 'metric_histogram';
    const metric =
      'metric_gauge' in emit
        ? emit.metric_gauge
        : 'metric_sum' in emit
          ? emit.metric_sum
          : emit.metric_histogram;
    return {
      [key]: { ...metric, where: andWhere(build, HAS_DATA, metric.where) },
    } as ComposedEmitKind;
  };
  return 'multi' in prepared
    ? { multi: { ...prepared.multi, events: prepared.multi.events.map(filter) } }
    : filter(prepared);
}
