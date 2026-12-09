import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { q, type QueryBuilder, type QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type {
  ComposedEmitValue,
  EmitWorkflowRefValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { IdentityChangeDefinition } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import {
  DETECTION_ATTRIBUTES,
  DETECTION_ALERT_ATTRIBUTES,
  detectorAttributeName,
} from '../records/detection_attributes.ts';
import { read } from '../../effects/emit_plan.ts';
import { ALERT_ATTRIBUTES } from '../records/record_attributes.ts';
import { groupKey, groupLabel } from '../records/identity_values.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import { DETECTION_KIND_COLUMN, DETECTION_LEVEL_COLUMN } from './detection_columns.ts';

import { BURN_RATE_SYNTHESIZED_COLUMNS } from './burn_rate_columns.ts';
import { CHANGES_COLUMNS } from './changes_evaluation.ts';
import { IDENTITY_COLUMNS } from './identity_evaluation.ts';
import { VALUE_CHANGE_COLUMNS } from './value_change_state.ts';

/** The run's workflow ref followed by `suffix`, which the records read when they are built. */
export const workflowRefValue = (suffix = ''): EmitWorkflowRefValue => ({
  workflow_ref: { suffix },
});

/** Default event names retain detector identity independently of optional alerting and advice. */
export const detectionEventName = (kind: DetectionKind): string => `noemata.detection.${kind}`;

const INSTANCE_PREFIX = q.cached.string('instance:');

/** `quiet` while the detection has no level, `firing` otherwise. */
const ALERT_STATE = q.cached.case({
  branches: [
    {
      when: q.cached.isNull(q.cached.ident(DETECTION_LEVEL_COLUMN)),
      then: q.cached.string('quiet'),
    },
  ],
  else: q.cached.string('firing'),
});

/**
 * The identity expressions of the group-by columns `groupBy`: the group key,
 * the instance hash over the key, and the group label, built with `build`,
 * the builders of the document that names the columns.
 */
export class DetectionGroupIdentity implements InternedHolder {
  readonly groupBy: readonly string[];
  /** The encoded group-by values ({@link groupKey}). */
  readonly key: QueryExpressionNode;
  /** SHA-256 of `instance:` followed by {@link key}. */
  readonly instance: QueryExpressionNode;
  /** The display label of the group-by values ({@link groupLabel}). */
  readonly label: QueryExpressionNode;

  constructor(build: QueryBuilder, groupBy: readonly string[]) {
    this.groupBy = groupBy;
    this.key = groupKey(build, groupBy);
    this.instance = build.sha256Hex(build.concat([INSTANCE_PREFIX, this.key]));
    this.label = groupLabel(build, groupBy);
  }

  /** Passes the key, the instance and the label to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.key);
    mark.node(this.instance);
    mark.node(this.label);
  }
}

/** Builds a query expression for SHA-256 of `instance:` followed by the group key. */
export function detectionInstance(
  build: QueryBuilder,
  groupBy: readonly string[],
): QueryExpressionNode {
  return new DetectionGroupIdentity(build, groupBy).instance;
}

/**
 * The identity attributes of a detection's records. The name is `name`, or
 * the run's workflow ref without one. `observed` contains the observed frame
 * attributes, or is empty when no frame is selected.
 */
export function detectionIdentityAttributes(
  kind: DetectionKind,
  identity: DetectionGroupIdentity,
  name: string | undefined,
  observed: Record<string, ComposedEmitValue>,
): Record<string, ComposedEmitValue> {
  const { groupBy } = identity;
  return {
    [DETECTION_ATTRIBUTES.kind]: { literal: kind },
    [DETECTION_ATTRIBUTES.name]: name === undefined ? workflowRefValue() : { literal: name },
    [DETECTION_ATTRIBUTES.instance]: { expression: identity.instance },
    [DETECTION_ATTRIBUTES.key]: { expression: identity.key },
    ...(groupBy.length > 0 && {
      [DETECTION_ATTRIBUTES.label]: { expression: identity.label },
    }),
    ...Object.fromEntries(
      groupBy.map((column) => [`${DETECTION_ATTRIBUTES.group}.${column}`, read(column)]),
    ),
    ...observed,
  };
}

/** Detector measurements are separate from alert lifecycle columns. */
export function detectorAttributes(
  build: QueryBuilder,
  kind: DetectionKind,
  columns: readonly string[],
  change?: IdentityChangeDefinition,
): Record<string, ComposedEmitValue> {
  const attributes: Record<string, ComposedEmitValue> = {};
  const add = (field: string, column: string, timestamp = false) => {
    if (columns.includes(column)) {
      attributes[detectorAttributeName(kind, field)] = timestamp
        ? {
            expression: build.isoTimestamp(build.ident(column)),
          }
        : read(column);
    }
  };
  switch (kind) {
    case 'threshold':
      add('value', 'value');
      break;
    case 'burn_rate':
      for (const column of BURN_RATE_SYNTHESIZED_COLUMNS) {
        add(column, column, column === 'exhausts_at');
      }
      break;
    case 'extract':
      add('source.event_name', 'EventName');
      break;
    case 'appears':
      add('first_seen', IDENTITY_COLUMNS.firstSeen, true);
      add('last_seen', IDENTITY_COLUMNS.lastSeen, true);
      break;
    case 'disappears':
      add('last_seen', IDENTITY_COLUMNS.lastSeenAt, true);
      break;
    case 'value_change':
      add('from', VALUE_CHANGE_COLUMNS.before);
      add('to', VALUE_CHANGE_COLUMNS.value);
      break;
    case 'changes':
      for (const [field, column] of Object.entries({
        type: CHANGES_COLUMNS.type,
        direction: CHANGES_COLUMNS.direction,
        magnitude: CHANGES_COLUMNS.magnitude,
        severity_text: CHANGES_COLUMNS.severity,
        from: CHANGES_COLUMNS.valueBefore,
        to: CHANGES_COLUMNS.valueAfter,
        boundary: CHANGES_COLUMNS.boundary,
      })) {
        add(field, column);
      }
      break;
  }
  if (kind === 'threshold' || kind === 'burn_rate' || kind === 'changes' || kind === 'disappears') {
    add('values', ALERT_ATTRIBUTES.values);
  }
  for (const field of ['of', 'from', 'to'] as const) {
    if (change?.[field] !== undefined) {
      attributes[detectorAttributeName(kind, field)] = change[field];
    }
  }
  return attributes;
}

/** Public alert attributes on a transition; one-shot findings carry no persistent state. */
export function detectionAlertAttributes(
  columns: readonly string[],
  persistent: boolean,
): Record<string, ComposedEmitValue> {
  const attributes: Record<string, ComposedEmitValue> = {
    [DETECTION_ALERT_ATTRIBUTES.transition]: read(DETECTION_KIND_COLUMN),
    [DETECTION_ALERT_ATTRIBUTES.level]: read(DETECTION_LEVEL_COLUMN),
  };
  for (const [field, column] of Object.entries({
    [DETECTION_ALERT_ATTRIBUTES.previous_level]: ALERT_ATTRIBUTES.previousLevel,
    [DETECTION_ALERT_ATTRIBUTES.evaluated_level]: ALERT_ATTRIBUTES.evaluatedLevel,
    [DETECTION_ALERT_ATTRIBUTES.evaluated_levels]: ALERT_ATTRIBUTES.evaluatedLevels,
    [DETECTION_ALERT_ATTRIBUTES.reason]: ALERT_ATTRIBUTES.reason,
    ...(persistent ? { [DETECTION_ALERT_ATTRIBUTES.fired_at]: ALERT_ATTRIBUTES.firedAt } : {}),
  })) {
    if (columns.includes(column)) {
      attributes[field] = read(column);
    }
  }
  for (const column of columns.filter(
    (name) =>
      name === ALERT_ATTRIBUTES.condition || name.startsWith(`${ALERT_ATTRIBUTES.condition}.`),
  )) {
    attributes[
      `${DETECTION_ALERT_ATTRIBUTES.condition}${column.slice(ALERT_ATTRIBUTES.condition.length)}`
    ] = read(column);
  }
  if (persistent) {
    attributes[DETECTION_ALERT_ATTRIBUTES.state] = { expression: ALERT_STATE };
  }
  return attributes;
}
