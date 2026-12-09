import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import { ZERO } from '@noemata/sql/query_literals.ts';
import { q, type QueryBuilder } from '@noemata/sql/query_node.ts';
import {
  markComposedEmitProps,
  type ComposedEmitKind,
  type ComposedEmitProps,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import type { ExprEmitProps } from '@noemata/frames-schema/effects/emit_schema.ts';
import type { AuthoredAlertEmit } from '@noemata/frames-schema/workflows/detection/alert_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import {
  DETECTION_ALERT_ATTRIBUTES,
  detectorAttributeName,
} from '../records/detection_attributes.ts';
import { selectAlertEmit } from './alert_emit_selection.ts';
import { LEVEL_LITERALS, LEVEL_RANKS } from './alert_level_case.ts';
import { ALERT_STATE_COLUMNS } from './alert_state.ts';
import type { DetectionKind } from './detection_runtime_settings.ts';
import type { BurnRateLattice } from './burn_rate_lattice.ts';
import { burnRateMetricEmits } from './burn_rate_emit.ts';
import { DETECTION_KIND_COLUMN, DETECTION_LEVEL_COLUMN } from './detection_columns.ts';

/** OTel instrument name of the default sparse alert-state gauge. */
export const ALERT_STATE_METRIC_NAME = DETECTION_ALERT_ATTRIBUTES.level;

const LEVEL = q.cached.ident(DETECTION_LEVEL_COLUMN);

/** Held severity rank, with zero for resolution and retirement. The branches follow `ALERT_LEVELS`. */
const ALERT_LEVEL_RANK_EXPRESSION = q.cached.case({
  branches: [
    {
      when: q.cached.binary(LEVEL, { equal: {} }, LEVEL_LITERALS.critical),
      then: LEVEL_RANKS.critical,
    },
    {
      when: q.cached.binary(LEVEL, { equal: {} }, LEVEL_LITERALS.warning),
      then: LEVEL_RANKS.warning,
    },
    {
      when: q.cached.binary(LEVEL, { equal: {} }, LEVEL_LITERALS.info),
      then: LEVEL_RANKS.info,
    },
  ],
  else: ZERO,
});

/**
 * Freezes the plain objects and arrays of `value`, a module constant that
 * every workflow shares. Query nodes and other class instances stay as they
 * are.
 */
function frozen<T>(value: T): T {
  if (typeof value === 'object' && value !== null) {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (Array.isArray(value) || prototype === Object.prototype) {
      for (const child of Object.values(value)) {
        frozen(child);
      }
      Object.freeze(value);
    }
  }
  return value;
}

/** A log with no fields; the record compiler synthesizes body, severity, and attributes. */
const LOG = frozen({ log: {} }) satisfies ComposedEmitKind & ComposedEmitProps;

/** Emits one point per firing evaluation and one final zero on resolution or retirement. */
const ALERT_STATE_GAUGE: ComposedEmitKind = frozen({
  metric_gauge: {
    name: ALERT_STATE_METRIC_NAME,
    value: { expression: ALERT_LEVEL_RANK_EXPRESSION },
    where: `${DETECTION_LEVEL_COLUMN} IS NOT NULL OR ${DETECTION_KIND_COLUMN} IN ('resolved', 'retired')`,
    attributes: {
      [DETECTION_ALERT_ATTRIBUTES.fired_at]: { identifier: ALERT_STATE_COLUMNS.firedAt },
      [DETECTION_ALERT_ATTRIBUTES.level_since]: { identifier: ALERT_STATE_COLUMNS.levelSince },
    },
  },
});

/**
 * The default alert emit: a transition log with no fields plus the sparse
 * state gauge. Routing selects transition rows for logs and settled rows for
 * metrics.
 */
export const DEFAULT_ALERT_EMIT: ComposedEmitProps = frozen({
  multi: { events: [LOG, ALERT_STATE_GAUGE] },
});

/** The logs of {@link DEFAULT_ALERT_EMIT}, which `selectAlertEmit` selects. */
const DEFAULT_ALERT_LOGS: ComposedEmitProps = frozen({ multi: { events: [LOG] } });

/** The metrics of {@link DEFAULT_ALERT_EMIT}, which `selectAlertEmit` selects. */
const DEFAULT_ALERT_METRICS: ComposedEmitProps = frozen({
  multi: { events: [ALERT_STATE_GAUGE] },
});

/** `selectAlertEmit` of `emit`, which reads constants for {@link DEFAULT_ALERT_EMIT}. */
function selectedAlertEmit(
  emit: ComposedEmitProps | undefined,
  logs: boolean,
): ComposedEmitProps | null {
  if (emit === DEFAULT_ALERT_EMIT) {
    return logs ? DEFAULT_ALERT_LOGS : DEFAULT_ALERT_METRICS;
  }
  return selectAlertEmit(emit, logs);
}

/**
 * Normalize the authored `alert.emit` into the routable emit shape, or
 * `undefined` when the author has opted out.
 *
 * - `true` or absent → {@link DEFAULT_ALERT_EMIT} (log-on-transition + sparse gauge), or a
 *   transition log alone when the alert is not `persistent`
 * - `false` or `[]` → `undefined` (state machine runs, nothing emitted)
 * - a single emit → passthrough
 * - a non-empty array of leaf {@link EmitKind}s → wrapped in `multi.events`
 */
export function resolveAlertEmit(
  authored: AuthoredAlertEmit | undefined,
  persistent = true,
): ComposedEmitProps | undefined {
  if (authored === undefined || authored === true) {
    return persistent ? DEFAULT_ALERT_EMIT : LOG;
  }
  if (authored === false) {
    return undefined;
  }
  if (Array.isArray(authored)) {
    if (authored.length === 0) {
      return undefined;
    }
    return { multi: { events: [...authored] } };
  }
  if ('multi' in authored) {
    // The multi wrapper's shared row context (`where`, `order_by`, `limit`,
    // `time`, `attributes`, `resource_attributes`, `service_name`) would
    // apply to both the transition-log branch and the per-evaluation
    // metric branch when `selectAlertEmit` splits by kind. Those two
    // branches run over different row sets with different column
    // schemas, so a shared context is ambiguous by construction. Author
    // the context on individual `events` instead.
    const base = authored.multi;
    if (
      base.where !== undefined ||
      base.order_by !== undefined ||
      base.limit !== undefined ||
      base.time !== undefined ||
      base.attributes !== undefined ||
      base.resource_attributes !== undefined ||
      base.service_name !== undefined
    ) {
      throw new DetectionConfigError(
        '`alert.emit: { multi: { … } }` cannot carry `where`, `order_by`, `limit`, `time`, `attributes`, `resource_attributes`, or `service_name` on the wrapper: those apply to both the transition-log branch and the per-evaluation metric branch, which run over different row sets. Author the row context on individual `events` instead.',
      );
    }
  }
  return authored;
}

/** A threshold row whose `value` is a finite number, which the value gauge measures. */
const FINITE_VALUE = q.cached.isFiniteNumber(q.cached.ident('value'));

type DetectionEmitConfig =
  { kind: 'burn_rate'; lattice: BurnRateLattice } | { kind: Exclude<DetectionKind, 'burn_rate'> };

/** The gauge of a threshold's `value`. */
const THRESHOLD_VALUE_GAUGE: ComposedEmitKind = frozen({
  metric_gauge: {
    name: detectorAttributeName('threshold', 'value'),
    value: { identifier: 'value' },
    where: { expression: FINITE_VALUE },
  },
});

/** The default detector emit of a threshold that alerts: the value gauge. */
const THRESHOLD_ALERTING_EMIT: ComposedEmitProps = frozen({
  multi: { events: [THRESHOLD_VALUE_GAUGE] },
});

/** The default detector emit of a threshold without an alert: a log and the value gauge. */
const THRESHOLD_EMIT: ComposedEmitProps = frozen({
  multi: { events: [LOG, THRESHOLD_VALUE_GAUGE] },
});

/** The default detector emit of a kind without detector metrics and without an alert. */
const LOG_DETECTION_EMIT: ComposedEmitProps = frozen({ multi: { events: [LOG] } });

/** The log of a one-shot finding that no alert level classifies. */
const UNCLASSIFIED_LOG: ComposedEmitProps = frozen({
  log: { where: `${DETECTION_KIND_COLUMN} IS NULL` },
});

/**
 * Default measurement streams are independent of alert admission and
 * transition filters. The emits of every kind but `burn_rate`, whose gauges
 * follow its lattice, are module constants.
 */
export function defaultDetectionEmit(
  build: QueryBuilder,
  config: DetectionEmitConfig,
  alerting: boolean,
): ComposedEmitProps | null {
  if (config.kind === 'threshold') {
    return alerting ? THRESHOLD_ALERTING_EMIT : THRESHOLD_EMIT;
  }
  if (config.kind === 'burn_rate') {
    const metrics = burnRateMetricEmits(config.lattice);
    return { multi: { events: alerting ? metrics : [LOG, ...metrics] } };
  }
  return alerting ? null : LOG_DETECTION_EMIT;
}

/** Resolves the transition logs, alert metrics, and settled detector output of the authored emits. */
export function resolveDetectionEmits(
  build: QueryBuilder,
  input: DetectionEmitConfig & {
    alert: { emit?: AuthoredAlertEmit } | undefined;
    detectionEmit?: boolean | ExprEmitProps;
  },
): {
  transitionLogEmit: ComposedEmitProps[];
  /** Alert metrics over the settled alert rows, emitted by `@expr/alert_record`. */
  alertMetricEmit: ComposedEmitProps | null;
  /** Detector output over the settled rows, emitted by the detect step. */
  settledEmit: ComposedEmitProps[];
  requiresCollector: boolean;
} {
  const { kind, alert, detectionEmit } = input;
  const oneShot = ['appears', 'changes', 'value_change'].includes(kind);
  const alertEmit = alert === undefined ? undefined : resolveAlertEmit(alert.emit, !oneShot);
  const detector =
    detectionEmit === false
      ? null
      : detectionEmit === undefined || detectionEmit === true
        ? defaultDetectionEmit(build, input, alert !== undefined)
        : detectionEmit;
  const transitionLogEmit =
    alert === undefined
      ? []
      : [selectedAlertEmit(alertEmit, true), selectAlertEmit(detector ?? undefined, true)].filter(
          (emit): emit is ComposedEmitProps => emit !== null,
        );
  const settledEmit: ComposedEmitProps[] = [];
  const alertMetricEmit = selectedAlertEmit(alertEmit, false);
  const detectorOutput =
    alert === undefined ? detector : selectAlertEmit(detector ?? undefined, false);
  // One-shot classification must preserve findings that match no alert level.
  if (alert !== undefined && oneShot && detectionEmit !== false) {
    const unclassified =
      detectionEmit === undefined || detectionEmit === true
        ? null
        : selectAlertEmit(detectionEmit, true);
    if (unclassified === null) {
      if (detectionEmit === undefined || detectionEmit === true) {
        settledEmit.push(UNCLASSIFIED_LOG);
      }
    } else {
      const onlyUnclassified = (event: ComposedEmitKind): ComposedEmitKind => {
        if (!('log' in event)) {
          return event;
        }
        return {
          log: {
            ...event.log,
            where:
              event.log.where === undefined
                ? `${DETECTION_KIND_COLUMN} IS NULL`
                : `(${DETECTION_KIND_COLUMN} IS NULL) AND (${event.log.where})`,
          },
        };
      };
      settledEmit.push(
        'multi' in unclassified
          ? {
              multi: {
                ...unclassified.multi,
                events: unclassified.multi.events.map(onlyUnclassified),
              },
            }
          : onlyUnclassified(unclassified),
      );
    }
  }
  if (detectorOutput !== null) {
    settledEmit.push(detectorOutput);
  }
  return {
    transitionLogEmit,
    alertMetricEmit,
    settledEmit,
    requiresCollector:
      transitionLogEmit.length > 0 || alertMetricEmit !== null || settledEmit.length > 0,
  };
}

/** The resolved emits of a detection; see {@link resolveDetectionEmits}. */
export type ResolvedDetectionEmits = ReturnType<typeof resolveDetectionEmits>;

/** Passes the expressions of each emit of `emits` to `mark`. */
export function markResolvedDetectionEmits(
  {
    transitionLogEmit,
    alertMetricEmit,
    settledEmit,
  }: MarkedFields<
    ResolvedDetectionEmits,
    {
      transitionLogEmit: 'mark';
      alertMetricEmit: 'mark';
      settledEmit: 'mark';
      requiresCollector: 'skip';
    }
  >,
  mark: InternedMark,
): void {
  for (const emit of transitionLogEmit) {
    markComposedEmitProps(emit, mark);
  }
  if (alertMetricEmit !== null) {
    markComposedEmitProps(alertMetricEmit, mark);
  }
  for (const emit of settledEmit) {
    markComposedEmitProps(emit, mark);
  }
}
