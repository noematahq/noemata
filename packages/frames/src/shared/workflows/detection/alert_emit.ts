import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitProps,
  ComposedEmitValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { EmitValue } from '@noemata/frames-schema/effects/emit_schema.ts';
import type { IdentityChangeDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import { read } from '../../effects/emit_plan.ts';
import { observedFrameAttributes, type ObservedRoute } from './observed_route.ts';
import { detectionFindingTime } from './detection_finding_time.ts';
import { ALERT_TRANSITION_COLUMNS } from './alert_columns.ts';
import { DETECTION_KIND_COLUMN } from './detection_columns.ts';
import { NotNullRowPredicate } from './not_null_row_predicate.ts';
import {
  detectionAlertAttributes,
  detectionEventName,
  detectionIdentityAttributes,
  detectorAttributes,
  type DetectionGroupIdentity,
} from './detection_record.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import { recommendationAttributes } from './recommendation_attributes.ts';

/** A row the alert machine records a transition for: its detection kind is not null. */
export const ALERT_TRANSITION_ROW = new NotNullRowPredicate(q.cached, DETECTION_KIND_COLUMN);

/** Decorate the machine's transition rows with detector identity and optional advice. */
export function alertEmitProps(
  build: QueryBuilder,
  options: {
    kind: DetectionKind;
    persistent: boolean;
    columns: readonly string[];
    /** The identity of the record group-by columns. */
    identity: DetectionGroupIdentity;
    observedRoute: ObservedRoute | null;
    body: ComposedEmitValue | null;
    attributes: Record<string, ComposedEmitValue> | null;
    resourceAttributes: Record<string, EmitValue> | null;
    recommend?: RecommendationDefinition;
    change?: IdentityChangeDefinition;
  },
): ComposedEmitProps {
  const time = detectionFindingTime(options.kind);
  return {
    log: {
      ...(time !== undefined && { time }),
      event_name: detectionEventName(options.kind),
      where: { expression: ALERT_TRANSITION_ROW.node },
      severity: { identifier: ALERT_TRANSITION_COLUMNS.severity },
      body: options.body ?? read(ALERT_TRANSITION_COLUMNS.body),
      id: { identifier: ALERT_TRANSITION_COLUMNS.eventId },
      attributes: {
        ...recommendationAttributes(options.recommend, options.attributes ?? {}),
        ...detectionIdentityAttributes(
          options.kind,
          options.identity,
          options.change?.name,
          observedFrameAttributes(build, options.observedRoute, options.columns),
        ),
        ...detectorAttributes(build, options.kind, options.columns, options.change),
        ...detectionAlertAttributes(options.columns, options.persistent),
      },
      ...(options.resourceAttributes !== null && {
        resource_attributes: options.resourceAttributes,
      }),
    },
  };
}
