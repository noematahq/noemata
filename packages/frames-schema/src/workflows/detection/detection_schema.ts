import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { QueryValueExpression } from '@noemata/sql/query_fragment.ts';
import { queryValueExpressionSchema } from '@noemata/sql/query_fragment.ts';
import type {
  QueryFlatGroupByClause,
  QueryOrderByClause,
  QuerySelectClause,
  QuerySelectItem,
  QueryValueExpressionText,
  QueryWhereExpression,
} from '@noemata/sql/structured_query.ts';
import {
  aliasedSelectItem,
  queryFlatGroupByClauseSchema,
  queryOrderByClauseSchema,
  querySelectClauseSchema,
  queryValueExpressionTextSchema,
  queryWhereExpressionTextSchema,
  queryTableExpressionTextSchema,
  queryWhereExpressionSchema,
} from '@noemata/sql/structured_query.ts';
import {
  asExpressibleSchema,
  type Expressible,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { workflowThenSchema, type WorkflowThen } from '../workflow_then.ts';
import type { ExpressionStructuredQuery } from '../../blocks/nodes/expressions/query/expression_structured_query.ts';
import { expressionStructuredQuerySchema } from '../../blocks/nodes/expressions/query/expression_structured_query.ts';
import type { ExprQuery } from '../../blocks/nodes/expressions/query/query_schema.ts';
import { exprQuerySchema } from '../../blocks/nodes/expressions/query/query_schema.ts';
import type { ExprUse } from '../../blocks/nodes/expressions/use/use_schema.ts';
import { exprUseSchema } from '../../blocks/nodes/expressions/use/use_schema.ts';
import type { DensifyFillValue } from '../../blocks/nodes/expressions/densify/densify_schema.ts';
import { densifyFillValueSchema } from '../../blocks/nodes/expressions/densify/densify_schema.ts';
import type {
  ChangesDetectorOptions,
  ChangesSeasonality,
} from '../../blocks/nodes/expressions/changes/changes_schema.ts';
import { changesDetectorOptionFields } from '../../blocks/nodes/expressions/changes/changes_schema.ts';
import type { ChangeKind } from '../../blocks/nodes/expressions/changes/change_kind.ts';
import type { EmitValue, ExprEmitProps } from '../../effects/emit_schema.ts';
import {
  emitValueSchema,
  emitAttributeMapSchema,
  emitResourceAttributeMapSchema,
  exprEmitPropsSchema,
} from '../../effects/emit_schema.ts';
import { workflowsDocument } from '../../schema_documents.ts';
import type { WorkflowDuration } from '../workflow_duration.ts';
import { workflowDurationSchema } from '../workflow_duration.ts';
import type { AlertLevel } from '../records/record_severity.ts';
import {
  recommendationDefinitionSchema,
  type RecommendationDefinition,
} from './recommendation_schema.ts';
import type {
  AlertOrderBy,
  AlertPersistence,
  AlertStateDefinition,
  AuthoredAlertEmit,
  AuthoredAlertStateDefinition,
  ValueComparator,
  WorkflowValueComparator,
} from './alert_schema.ts';
import {
  alertOrderBySchema,
  alertPersistenceSchema,
  alertStateDefinitionSchema,
  authoredAlertEmitSchema,
  valueComparatorSchema,
} from './alert_schema.ts';
import { DetectionConfigError } from './detection_errors.ts';

/** The internal expression a workflow's `execute: { detect }` folds into. */
export const DETECT_TYPE = '@expr/detect';

/**
 * What a detection evaluates: a view table by name, a structured sub-query,
 * a query expression, or a reusable expression reference producing a table.
 */
export type DetectionSource = string | ExpressionStructuredQuery | ExprQuery | ExprUse;

const detectionSourceSchema: Schema<DetectionSource> = workflowsDocument.def(
  'DetectionSource',
  ts.oneOf([
    queryTableExpressionTextSchema,
    ts.lazy(() => expressionStructuredQuerySchema),
    ts.lazy(() => exprQuerySchema),
    ts.lazy(() => exprUseSchema),
  ]) as Schema<DetectionSource>,
);

/**
 * Fields shared by every detection variant. `attributes` and
 * `resource_attributes` accept literals or SQL values and are inherited by
 * each emit, with emit-level maps overriding matching keys. Their SQL and
 * body SQL can read group and output columns. `threshold`, `appears`,
 * `disappears`, and `value_change` can also aggregate source columns. The
 * evaluation projects those aggregates beside the group columns. State stores
 * resource attribute values with each instance for transition rows after the
 * instance disappears; attributes and bodies use the current occurrence's
 * values.
 */
export interface DetectionBase {
  /** A connection or named connections evaluated over the public detector output. */
  then?: WorkflowThen;
  from: DetectionSource;
  where?: QueryWhereExpression;
  attributes?: Record<string, EmitValue>;
  resource_attributes?: Record<string, EmitValue>;
  recommend?: RecommendationDefinition;
  /**
   * Route pattern for the frame described by each detection record or gauge.
   * `{Column}` placeholders read output columns. When omitted, the runtime
   * considers descendant routes whose parameters all appear in `group_by` and
   * uses the route with the most parameters.
   */
  observed_route?: string;
}

const sourceFields = {
  from: detectionSourceSchema,
  where: queryWhereExpressionSchema,
} as const;

const attributeFields = {
  then: workflowThenSchema,
  attributes: emitAttributeMapSchema,
  resource_attributes: emitResourceAttributeMapSchema,
  recommend: recommendationDefinitionSchema,
  observed_route: ts.string({ minLength: 1 }),
} as const;

/**
 * Stateless per-row classification: each level is a SQL predicate over the
 * evaluation's output row, evaluated highest level first, and the winning
 * level lands on the output as the `level` column (`NULL` when none
 * matches). No lifecycle and no transition events — the stateful
 * `AlertStateDefinition` (levels with enter/leave hysteresis, persistence,
 * carried instance state) is the alert machine's surface, not this one.
 * `extract` classifies with it; `changes` extends it with one-shot records.
 */
interface DetectionClassification {
  levels: Partial<Record<AlertLevel, QueryValueExpressionText>>;
}

const classificationLevelsSchema = ts.object(
  {
    info: queryWhereExpressionTextSchema,
    warning: queryWhereExpressionTextSchema,
    critical: queryWhereExpressionTextSchema,
  },
  { additionalProperties: false, minProperties: 1 },
);

const detectionClassificationSchema = ts.exact<DetectionClassification>()(
  workflowsDocument.def(
    'DetectionClassification',
    ts.object(
      { levels: classificationLevelsSchema },
      { required: ['levels'], additionalProperties: false },
    ),
  ),
);

/**
 * Copy matching source rows out as records — the log-forwarding variant.
 * Stateless: the occurrence window is the cursor, and every run stands
 * alone.
 */
export interface DetectionExtract extends DetectionBase {
  /** Shape of the copied record; with `group_by`, one summarized row per group. */
  select?: QuerySelectClause;
  group_by?: QueryFlatGroupByClause;
  /**
   * Dedup identity per copied row. Defaults to a hash of the emitted values
   * and time plus an ordinal among identical rows, so re-runs re-emit the
   * same ids and the sink dedups.
   */
  id?: QueryValueExpressionText;
  /** Defaults to source time (`_ts`) descending when `limit` is set and no `group_by` summarizes the rows. */
  order_by?: QueryOrderByClause;
  /** Row cap per occurrence. */
  limit?: Expressible<number>;
  alert?: DetectionClassification;
  emit?: boolean | ExprEmitProps;
}

export const detectionExtractSchema = ts.exact<DetectionExtract>()(
  workflowsDocument.def(
    'DetectionExtract',
    // Property order mirrors the authoring guideline — source, row shape,
    // classification, attribute stamps, then the emit they all feed.
    ts.object(
      {
        ...sourceFields,
        select: querySelectClauseSchema,
        group_by: queryFlatGroupByClauseSchema,
        id: queryValueExpressionTextSchema,
        order_by: queryOrderByClauseSchema,
        limit: asExpressibleSchema(
          'DetectionExtractLimit',
          ts.number({ minimum: 1, multipleOf: 1 }),
        ),
        alert: detectionClassificationSchema,
        ...attributeFields,
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      { required: ['from'], additionalProperties: false },
    ),
  ),
);

/**
 * Alert while an aggregate crosses a comparator — the stateful reading
 * variant. Each occurrence evaluates `value` under the grouping over the
 * occurrence window; the alert machine carries instance state between
 * occurrences. Recommendation metadata decorates its transitions, and an
 * explicit log emit delivers them. A threshold needs `alert` or `emit`.
 */
export interface DetectionThreshold<Comparator = WorkflowValueComparator> extends DetectionBase {
  /** One instance per combination; absent = one ungrouped instance. */
  group_by?: QueryFlatGroupByClause;
  /** The reading: an aggregate under the grouping. */
  value: QueryValueExpressionText;
  /**
   * Guard ANDed into every level's enter condition, never leave — a volume
   * guard a comparator cannot hold (`"requests >= 20"`).
   */
  require?: QueryValueExpressionText;
  /**
   * Deterministic top-k evaluation — a cost guard. Rows trimmed here never
   * reach the machine, so they read as absent and `no_data` applies.
   */
  order_by?: QueryOrderByClause;
  limit?: Expressible<number>;
  alert?: AuthoredAlertStateDefinition<Comparator>;
  emit?: boolean | ExprEmitProps;
}

/** Build a threshold schema with concrete or template-bound comparator operands. */
function detectionThresholdSchemaFor<Comparator>(
  name: string,
  comparator: Schema<Comparator>,
): Schema<DetectionThreshold<Comparator>> {
  return workflowsDocument.def(
    name,
    ts.object(
      {
        ...sourceFields,
        group_by: queryFlatGroupByClauseSchema,
        value: queryValueExpressionTextSchema,
        require: queryWhereExpressionTextSchema,
        order_by: queryOrderByClauseSchema,
        limit: asExpressibleSchema(`${name}Limit`, ts.number({ minimum: 1, multipleOf: 1 })),
        alert: alertStateDefinitionSchema(name, comparator),
        ...attributeFields,
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      {
        required: ['from', 'value'],
        additionalProperties: false,
      },
    ),
  ) as Schema<DetectionThreshold<Comparator>>;
}

export const detectionThresholdSchema = detectionThresholdSchemaFor(
  'DetectionThreshold',
  valueComparatorSchema,
);

/**
 * The `changes` alert block: a per-finding classification whose matching
 * findings emit one classified detection event each at confirmation. A confirmed
 * change is a point in time, so there is no `for` and no `no_data`; `limit`,
 * `order_by`, and `body` are the machine's own.
 */
interface DetectionChangesAlert extends DetectionClassification {
  /** Cap on records per occurrence, admitted worst-first (largest magnitude). */
  limit?: Expressible<number>;
  /** The admission ranking under `limit`; row order wins over the default ranking. */
  order_by?: Expressible<AlertOrderBy>;
  /** Overrides the generated record body. */
  body?: EmitValue;
  /** Alert-lifecycle emit shorthand — same semantics as `AlertStateDefinition.emit`. */
  emit?: AuthoredAlertEmit;
}

const detectionChangesAlertSchema = ts.exact<DetectionChangesAlert>()(
  workflowsDocument.def(
    'DetectionChangesAlert',
    ts.object(
      {
        levels: classificationLevelsSchema,
        limit: asExpressibleSchema(
          'DetectionChangesAlertLimit',
          ts.number({ minimum: 1, multipleOf: 1 }),
        ),
        order_by: asExpressibleSchema('DetectionChangesAlertOrderBy', alertOrderBySchema),
        body: emitValueSchema,
        emit: authoredAlertEmitSchema,
      },
      { required: ['levels'], additionalProperties: false },
    ),
  ),
);

/**
 * Record when a series changes regime: a step, spike, dip, trend, or
 * distribution change in `value` aggregated per `interval` bucket over the
 * lookback `window`. Each occurrence re-aggregates the window, runs the
 * `@expr/changes` detector per series, and records each confirmed change
 * (at least `min_segment_size` buckets follow its boundary) once as a
 * `noemata.detection.changes` event; the optional alert block classifies confirmed
 * findings into one-shot detection records. The finding columns the
 * predicates read are `change_type` (the detector's kind),
 * `change_direction`, `change_magnitude`, `change_severity`,
 * `change_value_before`, `change_value_after`, and `change_boundary`.
 * Buckets are calendar-aligned (UTC), the same grid a chart's
 * `changes: true` annotations use. A per-series cursor retains the last
 * recorded boundary. The bucket query reads the source table.
 */
export interface DetectionChanges extends DetectionBase {
  /** One series per combination; absent = one series. */
  group_by?: QueryFlatGroupByClause;
  /** The series: `value` aggregated per `interval` bucket. */
  value: QueryValueExpressionText;
  /** Bucket width. Defaults to the occurrence window's width (the schedule's `every`). */
  interval?: Expressible<WorkflowDuration>;
  /** Lookback, quantized to whole buckets. At most 10,000 buckets. */
  window: Expressible<WorkflowDuration>;
  /**
   * The value of a bucket no source row falls in: `null` (default) leaves
   * the bucket out of the series, `0` counts it as a zero reading. Use `0`
   * for counts and sums, `null` for quantiles and averages.
   */
  fill?: Expressible<DensifyFillValue>;
  kinds?: Expressible<ChangeKind[]>;
  min_magnitude?: Expressible<number>;
  min_segment_size?: Expressible<number>;
  seasonality?: Expressible<ChangesSeasonality>;
  alert?: DetectionChangesAlert;
  emit?: boolean | ExprEmitProps;
}

const detectorOptionFields: {
  [K in keyof ChangesDetectorOptions]-?: Schema<NonNullable<ChangesDetectorOptions[K]>>;
} = changesDetectorOptionFields;

export const detectionChangesSchema = ts.exact<DetectionChanges>()(
  workflowsDocument.def(
    'DetectionChanges',
    ts.object(
      {
        ...sourceFields,
        group_by: queryFlatGroupByClauseSchema,
        value: queryValueExpressionTextSchema,
        interval: asExpressibleSchema('DetectionChangesInterval', workflowDurationSchema),
        window: asExpressibleSchema('DetectionChangesWindow', workflowDurationSchema),
        fill: asExpressibleSchema('DetectionChangesFill', densifyFillValueSchema),
        kinds: asExpressibleSchema('DetectionChangesKinds', detectorOptionFields.kinds),
        min_magnitude: asExpressibleSchema(
          'DetectionChangesMinMagnitude',
          detectorOptionFields.min_magnitude,
        ),
        min_segment_size: asExpressibleSchema(
          'DetectionChangesMinSegmentSize',
          detectorOptionFields.min_segment_size,
        ),
        seasonality: asExpressibleSchema(
          'DetectionChangesSeasonality',
          detectorOptionFields.seasonality,
        ),
        alert: detectionChangesAlertSchema,
        ...attributeFields,
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      { required: ['from', 'value', 'window'], additionalProperties: false },
    ),
  ),
);

/** Authored properties of an appearance or disappearance record. */
export interface IdentityChangeDefinition {
  name?: string;
  of?: EmitValue;
  from?: EmitValue;
  to?: EmitValue;
}

const identityChangeSchema = ts.exact<IdentityChangeDefinition>()(
  ts.object(
    { name: ts.string(), of: emitValueSchema, from: emitValueSchema, to: emitValueSchema },
    { additionalProperties: false },
  ),
);

/** Explicit batch width or whole-horizon evaluation for derived sources. */
type IdentityInitialization =
  { max_source_range: Expressible<WorkflowDuration> } | { batch: false };

export type ResolvedIdentityInitialization =
  { max_source_range: WorkflowDuration } | { batch: false };

/** Stable identity and source initialization shared by sighting and exact-value detectors. */
interface DetectionIdentityBase extends DetectionBase {
  /** Defaults to frame-sized seed batches; opt out when time slicing changes source semantics. */
  initialization?: IdentityInitialization;
  /** Properties of the emitted identity change. */
  change?: IdentityChangeDefinition;
  /** The identity being watched — required, it is the mechanism. */
  group_by: QueryFlatGroupByClause;
}

/** Records first sightings with optional one-shot alert classification. */
export interface DetectionAppears extends DetectionIdentityBase {
  /**
   * How long an absent identity stays known before its return counts as new
   * again — occurrences or duration, judged against occurrence timestamps.
   * Also the seed horizon at enable. Default `7d`; the seen set is always
   * bounded.
   */
  remember?: Expressible<AlertPersistence>;
  /**
   * `for` is the consecutive-sightings debounce (an identity must be present
   * that long before its appearance records; `no_data: hold` lets the count
   * survive a missed occurrence). Levels are SQL predicates over the
   * appearance row (the group columns, `first_seen`, `last_seen`).
   */
  alert?: AuthoredAlertStateDefinition<QueryValueExpressionText>;
  emit?: boolean | ExprEmitProps;
}

/**
 * The identity variants' `group_by`: one dimension, or a list with at least
 * one. The dimensions are the identity being watched, so an empty list
 * would track the whole source as one unnamed identity.
 */
const identityGroupBySchema = ts.exact<QueryFlatGroupByClause>()(
  workflowsDocument.def(
    'IdentityGroupBy',
    ts.oneOf([queryValueExpressionSchema, ts.array(queryValueExpressionSchema, { minItems: 1 })]),
  ),
);

const identitySourceFields = {
  ...sourceFields,
  ...attributeFields,
  group_by: identityGroupBySchema,
  change: identityChangeSchema,
  initialization: ts.taggedUnion([
    ts.robject({ batch: ts.boolean(false) }, { additionalProperties: false }),
    ts.object(
      {
        max_source_range: asExpressibleSchema(
          'DetectionIdentityInitializationRange',
          workflowDurationSchema,
        ),
      },
      { required: ['max_source_range'], additionalProperties: false },
    ),
  ]),
};

export const detectionAppearsSchema = ts.exact<DetectionAppears>()(
  workflowsDocument.def(
    'DetectionAppears',
    ts.object(
      {
        ...identitySourceFields,
        remember: asExpressibleSchema('DetectionAppearsRemember', alertPersistenceSchema),
        alert: alertStateDefinitionSchema('Appears', queryWhereExpressionTextSchema),
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      {
        required: ['from', 'group_by'],
        additionalProperties: false,
      },
    ),
  ),
);

/**
 * Alert when a known identity stops being sighted — the fire-on-missing
 * projection of the seen set; subsumes heartbeat detectors. The alert block's
 * `for` is the grace, levels are SQL predicates over the tracked row
 * (`misses`, `last_seen_at`, the group columns), and reappearance resolves.
 * The detector's conclusion of absence records a `noemata.detection.disappears` event. No
 * `order_by`/`limit`: a truncated sighting set would read as absence and
 * false-fire.
 */
export interface DetectionDisappears extends DetectionIdentityBase {
  /**
   * Absent this long (occurrences or duration, judged against occurrence
   * timestamps) → dropped from the seen set. Under the default
   * `no_data: resolve` the drop also resolves a firing alert;
   * `no_data: hold` keeps the alert firing past the drop until the identity
   * returns. Default `7d` — an omitted `forget` still bounds carried state.
   * `forget` must outlast the alert's `for.up`, or the detection could never
   * fire (checked at compile against the schedule).
   */
  forget?: Expressible<AlertPersistence>;
  alert?: AuthoredAlertStateDefinition<QueryValueExpressionText>;
  emit?: boolean | ExprEmitProps;
}

export const detectionDisappearsSchema = ts.exact<DetectionDisappears>()(
  workflowsDocument.def(
    'DetectionDisappears',
    ts.object(
      {
        ...identitySourceFields,
        forget: asExpressibleSchema('DetectionDisappearsForget', alertPersistenceSchema),
        alert: alertStateDefinitionSchema('Disappears', queryWhereExpressionTextSchema),
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      {
        required: ['from', 'group_by'],
        additionalProperties: false,
      },
    ),
  ),
);

/** Exact transitions of the latest non-null observation per stable identity. */
export interface DetectionValueChange extends DetectionIdentityBase {
  /** Watched SQL value; tuples compare related fields together. */
  value: QueryValueExpressionText;
  /** Row predicate selecting complete observations before latest-value selection. */
  require?: QueryValueExpressionText;
  /** Retained history and silent seed horizon. Defaults to seven days. */
  remember?: Expressible<WorkflowDuration>;
  alert?: DetectionChangesAlert;
  emit?: boolean | ExprEmitProps;
}

export const detectionValueChangeSchema = ts.exact<DetectionValueChange>()(
  workflowsDocument.def(
    'DetectionValueChange',
    ts.object(
      {
        ...identitySourceFields,
        value: queryValueExpressionTextSchema,
        require: queryWhereExpressionTextSchema,
        remember: asExpressibleSchema('DetectionValueChangeRemember', workflowDurationSchema),
        alert: detectionChangesAlertSchema,
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      { required: ['from', 'group_by', 'value'], additionalProperties: false },
    ),
  ),
);

/**
 * Alert while an SLO's error budget burns too fast: the multi-window
 * burn-rate variant. Each occurrence reads an SLI's counters over every
 * trailing window of the lattice and over the SLO window, and judges the
 * synthesized burn columns. `alert: true` selects the default multi-window
 * lattice; authored levels are SQL predicates over the synthesized columns
 * (`value`, `budget_remaining`, `burn_long_1`…`burn_short_4`). There is no
 * `order_by`/`limit`; `alert.limit` is the only cardinality bound. See
 * `packages/docs/content/docs/reference/frame-schema.md`.
 */
export interface DetectionBurnRate extends Omit<DetectionBase, 'from'> {
  /** View table declaring the SLI measure. */
  from: string;
  /** Name of an SLI measure on the source table. */
  sli: string;
  /** One SLO instance per combination; absent = one ungrouped SLO. */
  group_by?: QueryFlatGroupByClause;
  /** SLO target percentage, e.g. `99.9`. Strictly between 0 and 100. */
  objective: Expressible<number>;
  /** The SLO window the budget spans (a duration, at least one day). */
  window: Expressible<WorkflowDuration>;
  /**
   * `true` opts into the default multi-window lattice from the SRE
   * workbook (`14.4× / 6× / 3× / 1×` factors scaled to `window`, paired
   * long+short windows). `false` or absent runs recording-only — the
   * detection publishes measurements and evaluation events without an alert lifecycle.
   * An authored `AuthoredAlertStateDefinition` uses that instead.
   */
  alert?: boolean | AuthoredAlertStateDefinition<QueryValueExpressionText>;
  emit?: boolean | ExprEmitProps;
}

export const detectionBurnRateSchema = ts.exact<DetectionBurnRate>()(
  workflowsDocument.def(
    'DetectionBurnRate',
    ts.object(
      {
        ...sourceFields,
        group_by: queryFlatGroupByClauseSchema,
        from: queryTableExpressionTextSchema,
        sli: ts.string({ minLength: 1 }),
        objective: asExpressibleSchema(
          'DetectionBurnRateObjective',
          ts.number({ exclusiveMinimum: 0, exclusiveMaximum: 100 }),
        ),
        window: asExpressibleSchema('DetectionBurnRateWindow', workflowDurationSchema),
        alert: ts.oneOf([
          ts.boolean(),
          alertStateDefinitionSchema('BurnRate', queryWhereExpressionTextSchema),
        ]),
        ...attributeFields,
        emit: ts.oneOf([ts.boolean(), exprEmitPropsSchema]),
      },
      {
        required: ['from', 'sli', 'objective', 'window'],
        additionalProperties: false,
      },
    ),
  ),
);

/** The detection union under `execute: { detect }`, one key per variant (`dev-docs/detections.md` §2). */
export type DetectionDefinition =
  | { extract: DetectionExtract }
  | { threshold: DetectionThreshold }
  | { appears: DetectionAppears }
  | { disappears: DetectionDisappears }
  | { value_change: DetectionValueChange }
  | { changes: DetectionChanges }
  | { burn_rate: DetectionBurnRate };

export type ResolvedDetectionExtract = Omit<DetectionExtract, 'limit'> & { limit?: number };
export type ResolvedDetectionThreshold = Omit<
  DetectionThreshold<ValueComparator>,
  'limit' | 'alert'
> & {
  limit?: number;
  alert?: AlertStateDefinition<ValueComparator>;
};
export type ResolvedDetectionChanges = Omit<
  DetectionChanges,
  | 'interval'
  | 'window'
  | 'fill'
  | 'kinds'
  | 'min_magnitude'
  | 'min_segment_size'
  | 'seasonality'
  | 'alert'
> & {
  interval?: WorkflowDuration;
  window: WorkflowDuration;
  fill?: DensifyFillValue;
  kinds?: ChangeKind[];
  min_magnitude?: number;
  min_segment_size?: number;
  seasonality?: ChangesSeasonality;
  alert?: Omit<DetectionChangesAlert, 'limit' | 'order_by'> & {
    limit?: number;
    order_by?: AlertOrderBy;
  };
};
export type ResolvedDetectionAppears = Omit<
  DetectionAppears,
  'remember' | 'alert' | 'initialization'
> & {
  initialization?: ResolvedIdentityInitialization;
  remember?: AlertPersistence;
  alert?: AlertStateDefinition<QueryValueExpressionText>;
};
export type ResolvedDetectionDisappears = Omit<
  DetectionDisappears,
  'forget' | 'alert' | 'initialization'
> & {
  initialization?: ResolvedIdentityInitialization;
  forget?: AlertPersistence;
  alert?: AlertStateDefinition<QueryValueExpressionText>;
};
export type ResolvedDetectionValueChange = Omit<
  DetectionValueChange,
  'remember' | 'alert' | 'initialization'
> & {
  remember?: WorkflowDuration;
  initialization?: ResolvedIdentityInitialization;
  alert?: ResolvedDetectionChanges['alert'];
};
export type ResolvedDetectionBurnRate = Omit<
  DetectionBurnRate,
  'objective' | 'window' | 'alert'
> & {
  objective: number;
  window: WorkflowDuration;
  alert?: AlertStateDefinition<QueryValueExpressionText>;
};

export type ResolvedDetectionDefinition =
  | { extract: ResolvedDetectionExtract }
  | { threshold: ResolvedDetectionThreshold }
  | { appears: ResolvedDetectionAppears }
  | { disappears: ResolvedDetectionDisappears }
  | { value_change: ResolvedDetectionValueChange }
  | { changes: ResolvedDetectionChanges }
  | { burn_rate: ResolvedDetectionBurnRate };

export const detectionDefinitionSchema = ts.exact<DetectionDefinition>()(
  workflowsDocument.def(
    'DetectionDefinition',
    ts.taggedUnion([
      ts.robject({ extract: detectionExtractSchema }),
      ts.robject({ threshold: detectionThresholdSchema }),
      ts.robject({ appears: detectionAppearsSchema }),
      ts.robject({ disappears: detectionDisappearsSchema }),
      ts.robject({ value_change: detectionValueChangeSchema }),
      ts.robject({ changes: detectionChangesSchema }),
      ts.robject({ burn_rate: detectionBurnRateSchema }),
    ]),
  ),
);

/** The group-by dimensions as a list, empty when ungrouped. */
export function detectionGroupBy(definition: {
  group_by?: QueryFlatGroupByClause;
}): QueryValueExpression[] {
  const groupBy = definition.group_by;
  if (groupBy === undefined) {
    return [];
  }
  return Array.isArray(groupBy) ? [...groupBy] : [groupBy];
}

/**
 * The group-by dimensions as select items aliased under their derived output
 * names, so the output column is the name the machine joins on regardless of
 * how the dialect would name the expression.
 */
export function detectionGroupSelect(definition: {
  group_by?: QueryFlatGroupByClause;
}): QuerySelectItem[] {
  const names = detectionGroupNames(definition);
  return detectionGroupBy(definition).map((expression, index) =>
    aliasedSelectItem(names[index]!, expression),
  );
}

/**
 * The output column of one group-by dimension: a plain string or
 * `{ identifier }` names itself, and `{ sql }` uses its text. Unlike
 * {@link detectionGroupNames}, it accepts the names that detection output
 * reserves.
 */
export function detectionGroupName(value: QueryValueExpression): string {
  if (typeof value === 'string') {
    return value;
  }
  if ('identifier' in value && typeof value.identifier === 'string') {
    return value.identifier;
  }
  if ('sql' in value && typeof value.sql === 'string') {
    return value.sql;
  }
  throw new DetectionConfigError('a group_by dimension must have a stable string name.');
}

/**
 * The output column each group-by dimension lands under — the machine's
 * instance identity and the emitted `noemata.detection.group.<name>` keys. A plain
 * string or `{ identifier }` names itself; `{ sql }` uses its text as the
 * alias, so the name is stable across occurrences.
 */
export function detectionGroupNames(definition: { group_by?: QueryFlatGroupByClause }): string[] {
  const names = detectionGroupBy(definition).map(detectionGroupName);
  for (const name of names) {
    if (['detection_kind', 'alert_transition', 'severity', 'has_data'].includes(name)) {
      throw new DetectionConfigError(`group_by column "${name}" is reserved for detection output.`);
    }
  }
  return names;
}
