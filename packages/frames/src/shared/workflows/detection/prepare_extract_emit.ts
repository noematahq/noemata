import { NULL } from '@noemata/sql/query_literals.ts';
import type { QueryBuilder } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitProps as ExtractEmit,
  ComposedEmitValue,
  ComposedLogEmit,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import { RECORD_ATTRIBUTE_NAME_PATTERN } from '@noemata/frames-schema/workflows/records/record_names.ts';
import { detectionGroupNames } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { DetectionExtract } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  DETECTION_ALERT_ATTRIBUTES,
  detectorAttributeName,
} from '../records/detection_attributes.ts';
import { read } from '../../effects/emit_plan.ts';
import {
  expectObservedRouteColumns,
  observedRouteAttributes,
  type ObservedRoute,
} from './observed_route.ts';
import { recommendationAttributes } from './recommendation_attributes.ts';
import {
  DetectionGroupIdentity,
  detectionEventName,
  detectionIdentityAttributes,
} from './detection_record.ts';
import { DETECTION_LEVEL_COLUMN } from './detection_columns.ts';
import { emitAttributeMap, layerDetectionEmit, levelSeverity } from './detection_emit_layering.ts';
import { EXTRACT_TIME_COLUMNS } from './extract_evaluation.ts';
import { DetectionEmitProps } from './detection_emit_props.ts';

/**
 * The emit props of an extract over its evaluated table's columns: source-row
 * defaults, detector identity, advice, and authored emit overrides. The
 * identity, the alert condition, and the observed frame nodes are built
 * once, when the extract's instance is constructed; the returned props read
 * the columns of a table, which for an extract that selects `*` come from
 * each run's data.
 */
export function extractEmitProps(
  build: QueryBuilder,
  options: {
    detection: DetectionExtract;
    emit: ExtractEmit;
    observedRoute: ObservedRoute | null;
  },
): DetectionEmitProps {
  const { detection, emit, observedRoute } = options;
  const observed = observedRouteAttributes(build, observedRoute);
  const classified = detection.alert !== undefined;
  // `level` is a stamp only when the classification appended it; `Body` and
  // `EventName` are record fields whenever the source carries them.
  const fieldColumns: readonly string[] = [
    ...(classified ? [DETECTION_LEVEL_COLUMN] : []),
    'Body',
    'EventName',
  ];
  const identity = detectionIdentityAttributes(
    'extract',
    new DetectionGroupIdentity(build, detectionGroupNames(detection)),
    undefined,
    observed,
  );
  const alertStamps: Record<string, ComposedEmitValue> =
    detection.alert === undefined
      ? {}
      : {
          [DETECTION_ALERT_ATTRIBUTES.level]: read(DETECTION_LEVEL_COLUMN),
          [DETECTION_ALERT_ATTRIBUTES.condition]: {
            expression: build.case({
              operand: build.ident(DETECTION_LEVEL_COLUMN),
              branches: Object.entries(detection.alert.levels).map(([level, condition]) => ({
                when: build.string(level),
                then: build.string(condition),
              })),
              else: NULL,
            }),
          },
        };

  return new DetectionEmitProps([identity, alertStamps], (columns) => {
    expectObservedRouteColumns(observedRoute, columns);
    const timeColumn = (EXTRACT_TIME_COLUMNS as readonly string[]).find((name) =>
      columns.includes(name),
    );
    const selected: Record<string, ComposedEmitValue> = Object.fromEntries(
      columns
        .filter(
          (name) =>
            !fieldColumns.includes(name) &&
            name !== timeColumn &&
            RECORD_ATTRIBUTE_NAME_PATTERN.test(name),
        )
        .map((name) => [name, read(name)]),
    );
    const stamps: Record<string, ComposedEmitValue> = {
      ...alertStamps,
      ...(columns.includes('EventName') && {
        [detectorAttributeName('extract', 'source.event_name')]: read('EventName'),
      }),
    };
    return [
      layerDetectionEmit({
        emit,
        detection,
        selected,
        logAttributes: (attributes) => recommendationAttributes(detection.recommend, attributes),
        series: identity,
        ...(timeColumn !== undefined && { time: read(timeColumn) }),
        logDefaults: (authored: ComposedLogEmit): ComposedLogEmit => ({
          event_name: detectionEventName('extract'),
          ...authored,
          ...(authored.body === undefined && columns.includes('Body') && { body: read('Body') }),
          ...(authored.severity === undefined && classified && { severity: levelSeverity() }),
          ...(authored.id === undefined &&
            detection.id !== undefined && { id: { sql: detection.id } }),
          ...emitAttributeMap({
            ...authored.attributes,
            ...stamps,
            ...identity,
          }),
        }),
      }),
    ];
  });
}
