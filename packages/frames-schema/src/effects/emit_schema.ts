import { ts } from '@noemata/tinyschema';
import type { QueryFragmentObject } from '@noemata/sql/query_fragment.ts';
import { queryValueExpressionObjectSchema } from '@noemata/sql/query_fragment.ts';
import type {
  QueryOrderByClause,
  QueryValueExpressionText,
} from '@noemata/sql/structured_query.ts';
import {
  queryOrderByClauseSchema,
  queryValueExpressionTextSchema,
  queryWhereExpressionTextSchema,
} from '@noemata/sql/structured_query.ts';
import { workflowsDocument } from '../schema_documents.ts';
import {
  RECORD_ATTRIBUTE_NAME_PATTERN,
  RESOURCE_ATTRIBUTE_NAME_PATTERN,
} from '../workflows/records/record_names.ts';
import { effectInputSchema, effectOperatorInputSchema, type EffectInput } from './effect_input.ts';

/** The four severities an emitted record can carry (OTel severity text). */
export type EmitSeverity = 'debug' | 'info' | 'warn' | 'error';

/**
 * One per-row value. A bare string is invalid here: elsewhere in the
 * authored surface a bare string is SQL, and a value position is where that
 * reading becomes a trap (`"kind": "fired"` — the word, a column, or an
 * expression?). So a string states its meaning — `{ "literal": "fired" }`
 * or `{ "sql": "ServiceName" }` — while bare numbers and booleans stay
 * literals, since they have nothing to disambiguate. The row-set properties
 * (`where`, `order_by`, `limit`) are where a query is being written and
 * stay SQL text.
 */
export type EmitValue =
  number | boolean | { literal: string | number | boolean } | QueryFragmentObject;

const emitLiteralSchema = ts.robject(
  { literal: ts.oneOf([ts.string(), ts.number(), ts.boolean()]) },
  { additionalProperties: false },
);

export const emitValueSchema = ts.exact<EmitValue>()(
  workflowsDocument.def(
    'EmitValue',
    ts.oneOf([ts.number(), ts.boolean(), emitLiteralSchema, queryValueExpressionObjectSchema]),
  ),
);

/**
 * The record body and a recommendation's action add a third evaluation mode:
 * `{ "handlebars": … }` renders the template per row, its variables reading
 * the input table's columns by name — an in-memory transformation, never a
 * database query. The template is compiled once per emitted batch and
 * rendered per row.
 */
export type EmitBodyValue = EmitValue | { handlebars: string };

export const emitBodyValueSchema = ts.exact<EmitBodyValue>()(
  workflowsDocument.def(
    'EmitBodyValue',
    ts.oneOf([
      ts.number(),
      ts.boolean(),
      emitLiteralSchema,
      queryValueExpressionObjectSchema,
      ts.robject({ handlebars: ts.string() }, { additionalProperties: false }),
    ]),
  ),
);

// The attribute maps and the severity union appear in several object defs
// (LogEmit, StandaloneLogEmit, MultiEmit, the detection variants), so each is
// a named def — one copy in the generated schema files, referenced from every
// use.
export const emitAttributeMapSchema = workflowsDocument.def(
  'EmitAttributes',
  ts.object(
    {},
    {
      additionalProperties: emitValueSchema,
      propertyNames: ts.string({ pattern: RECORD_ATTRIBUTE_NAME_PATTERN.source }),
    },
  ),
);

export const emitResourceAttributeMapSchema = workflowsDocument.def(
  'EmitResourceAttributes',
  ts.object(
    {},
    {
      additionalProperties: emitValueSchema,
      propertyNames: ts.string({ pattern: RESOURCE_ATTRIBUTE_NAME_PATTERN.source }),
    },
  ),
);

/**
 * The per-row context shared by every emit: which input rows become records,
 * and the values every record carries. `where` contributes to the projection
 * query and is SQL over the input table; the value positions are
 * {@link EmitValue}. One emit is one query over the in-memory input table:
 * `order_by`/`limit` and plain column reads stay on the engine's in-memory
 * planner, a `where` or a computed `{ "sql": … }` value sends the table to
 * the database.
 */
export interface EmitRowContext {
  /** Filter over the input rows (SQL). */
  where?: QueryValueExpressionText;
  /**
   * Per-row record time. Defaults to the occurrence window's end. A SQL
   * value reads type-aware from the result: a temporal column as epoch
   * milliseconds, a `uint32` column as epoch seconds (the wire shape of a
   * ClickHouse `DateTime`), a string as a parsed date; a literal is a fixed
   * instant (an ISO `{ "literal": … }` string or bare epoch milliseconds).
   * A time that cannot be read fails its projection.
   */
  time?: EmitValue;
  /** Record attributes, per row. `null`/`undefined` evaluated values produce no attribute. */
  attributes?: Record<string, EmitValue>;
  /**
   * Resource identity, per row. Absent, records carry the emitting server's
   * own resource — the detector is the workload producing the judgment. When
   * authored, the map *is* the resource identity (the sink adds only its
   * `telemetry.*` tooling attributes), and rows with distinct evaluated maps
   * group into distinct resources — spec-shaped on-behalf-of emission.
   */
  resource_attributes?: Record<string, EmitValue>;
  /** Sugar for `resource_attributes['service.name']`. */
  service_name?: EmitValue;
}

/**
 * Row-set controls, on the shared context only: in a `multi`, children
 * narrow the shared row set with `where` and overlay `time` and the maps,
 * but never re-order or re-cap it.
 */
export interface EmitRowControls {
  order_by?: QueryOrderByClause;
  /** Row cap, after `where` and `order_by`. */
  limit?: number;
}

/** One log record per input row. */
export interface LogEmit extends EmitRowContext {
  /**
   * The record's `EventName`. Defaults to `noemata.extract`, so a
   * free-standing emit's records land in a shipped view.
   */
  event_name?: string;
  /**
   * A bare string is one of the four severities (schema-enforced); a per-row
   * severity is a SQL expression spelled `{ "sql": … }`, whose value must
   * evaluate to one of the four. Defaults to `info`.
   */
  severity?: EmitSeverity | QueryFragmentObject;
  /**
   * The record body: a literal, `{ "sql": … }` per row (a map or list keeps
   * its structure), or `{ "handlebars": … }` rendered per row over the
   * input columns it references.
   */
  body?: EmitBodyValue;
  /**
   * Dedup identity (`noemata.event.id`), as SQL per row — inherently
   * per-row, so it has no literal form. Defaults to a hash of the emitted
   * values and time, plus an ordinal among identical rows — a replay
   * reproduces the same ids, genuine duplicates stay distinct.
   */
  id?: QueryFragmentObject;
}

/**
 * OTel instrument naming: an alphabetic first character, then alphanumerics
 * and `_` `.` `-` `/`, at most 255 characters — checked in the schema so a
 * bad name fails validation instead of the metrics backend.
 */
const METRIC_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9_./-]{0,254}$/;

/** The descriptor every metric kind carries: the OTLP metric identity. */
export interface MetricEmitFields {
  /** The metric name ({@link METRIC_NAME_PATTERN}) — points with the same name/description/unit merge under one metric. */
  name: string;
  description?: string;
  unit?: string;
}

/**
 * One monotonic delta-sum data point per input row. The numeric and time
 * positions are bare SQL over the input table — a metric value is inherently
 * per row, so there is no literal/SQL ambiguity to disambiguate (a constant
 * is a SQL literal). Reads dedupe with max per (identity, time) then sum:
 * recomputing a deterministic aggregate over grow-only source data is
 * monotone, so the max per bucket is the freshest computation.
 */
export interface MetricSumEmit extends EmitRowContext, MetricEmitFields {
  value: QueryValueExpressionText;
  /**
   * The point's interval start. Defaults to the occurrence window's start;
   * required when `time` is authored, so per-row point times never produce
   * overlapping delta intervals.
   */
  start_time?: QueryValueExpressionText;
}

/** One gauge data point per input row — an instantaneous reading, no interval. */
export interface MetricGaugeEmit extends EmitRowContext, MetricEmitFields {
  value: QueryValueExpressionText;
}

/**
 * One delta-histogram data point per input row, with no explicit bounds and
 * one +Inf bucket: a pre-aggregated count and sum without claiming a
 * distribution.
 */
export interface MetricHistogramEmit extends EmitRowContext, MetricEmitFields {
  count: QueryValueExpressionText;
  sum: QueryValueExpressionText;
  /** As on `metric_sum`: defaults to the occurrence window's start; required when `time` is authored. */
  start_time?: QueryValueExpressionText;
}

/** One emit kind (see `dev-docs/detections.md` §4). */
export type EmitKind =
  | { log: LogEmit }
  | { metric_sum: MetricSumEmit }
  | { metric_gauge: MetricGaugeEmit }
  | { metric_histogram: MetricHistogramEmit };

/**
 * Props for `@expr/emit`: one emit, or `multi` — the shared row context
 * applies first, each child narrowing (`where` ANDs) or overlaying (`time`
 * and the maps, per key), with one evaluation and one upload of the input
 * table for all children.
 */
export type ExprEmitProps =
  | { log: LogEmit & EmitRowControls }
  | { metric_sum: MetricSumEmit & EmitRowControls }
  | { metric_gauge: MetricGaugeEmit & EmitRowControls }
  | { metric_histogram: MetricHistogramEmit & EmitRowControls }
  | { multi: EmitRowContext & EmitRowControls & { events: EmitKind[] } };

export type ExprEmitOperator = {
  '@expr/emit': ExprEmitProps | EffectInput<ExprEmitProps>;
};

const severitySchema = workflowsDocument.def(
  'EmitSeverityValue',
  ts.oneOf([ts.string(['debug', 'info', 'warn', 'error']), queryValueExpressionObjectSchema]),
);

const logEmitFields = {
  event_name: ts.string(),
  severity: severitySchema,
  body: emitBodyValueSchema,
  id: queryValueExpressionObjectSchema,
} as const;

const rowContextFields = {
  where: queryWhereExpressionTextSchema,
  time: emitValueSchema,
  attributes: emitAttributeMapSchema,
  resource_attributes: emitResourceAttributeMapSchema,
  service_name: emitValueSchema,
} as const;

const rowControlFields = {
  order_by: queryOrderByClauseSchema,
  limit: ts.number({ minimum: 1, multipleOf: 1 }),
} as const;

const metricFields = {
  name: ts.string({ pattern: METRIC_NAME_PATTERN.source }),
  description: ts.string(),
  unit: ts.string(),
} as const;

const metricSumFields = {
  ...metricFields,
  value: queryValueExpressionTextSchema,
  start_time: queryValueExpressionTextSchema,
} as const;

const metricGaugeFields = {
  ...metricFields,
  value: queryValueExpressionTextSchema,
} as const;

const metricHistogramFields = {
  ...metricFields,
  count: queryValueExpressionTextSchema,
  sum: queryValueExpressionTextSchema,
  start_time: queryValueExpressionTextSchema,
} as const;

// Each union arm's object is its own named def, so every taggedUnion below
// reads as a list of references and the generated schema holds one copy per
// shape.
const logEmitSchema = workflowsDocument.def(
  'LogEmit',
  ts.object({ ...logEmitFields, ...rowContextFields }, { additionalProperties: false }),
);

const metricSumEmitSchema = workflowsDocument.def(
  'MetricSumEmit',
  ts.object(
    { ...metricSumFields, ...rowContextFields },
    { required: ['name', 'value'], additionalProperties: false },
  ),
);

const metricGaugeEmitSchema = workflowsDocument.def(
  'MetricGaugeEmit',
  ts.object(
    { ...metricGaugeFields, ...rowContextFields },
    { required: ['name', 'value'], additionalProperties: false },
  ),
);

const metricHistogramEmitSchema = workflowsDocument.def(
  'MetricHistogramEmit',
  ts.object(
    { ...metricHistogramFields, ...rowContextFields },
    { required: ['name', 'count', 'sum'], additionalProperties: false },
  ),
);

export const emitKindSchema = ts.exact<EmitKind>()(
  workflowsDocument.def(
    'EmitKind',
    ts.taggedUnion([
      ts.robject({ log: logEmitSchema }),
      ts.robject({ metric_sum: metricSumEmitSchema }),
      ts.robject({ metric_gauge: metricGaugeEmitSchema }),
      ts.robject({ metric_histogram: metricHistogramEmitSchema }),
    ]),
  ),
);

const standaloneLogEmitSchema = workflowsDocument.def(
  'StandaloneLogEmit',
  ts.object(
    { ...logEmitFields, ...rowContextFields, ...rowControlFields },
    { additionalProperties: false },
  ),
);

const standaloneMetricSumEmitSchema = workflowsDocument.def(
  'StandaloneMetricSumEmit',
  ts.object(
    { ...metricSumFields, ...rowContextFields, ...rowControlFields },
    { required: ['name', 'value'], additionalProperties: false },
  ),
);

const standaloneMetricGaugeEmitSchema = workflowsDocument.def(
  'StandaloneMetricGaugeEmit',
  ts.object(
    { ...metricGaugeFields, ...rowContextFields, ...rowControlFields },
    { required: ['name', 'value'], additionalProperties: false },
  ),
);

const standaloneMetricHistogramEmitSchema = workflowsDocument.def(
  'StandaloneMetricHistogramEmit',
  ts.object(
    { ...metricHistogramFields, ...rowContextFields, ...rowControlFields },
    { required: ['name', 'count', 'sum'], additionalProperties: false },
  ),
);

const multiEmitSchema = workflowsDocument.def(
  'MultiEmit',
  ts.object(
    {
      ...rowContextFields,
      ...rowControlFields,
      events: ts.array(emitKindSchema, { minItems: 1 }),
    },
    { required: ['events'], additionalProperties: false },
  ),
);

export const exprEmitPropsSchema = ts.exact<ExprEmitProps>()(
  workflowsDocument.def(
    'ExprEmitProps',
    ts.oneOf([
      ts.robject({ log: standaloneLogEmitSchema }),
      ts.robject({ metric_sum: standaloneMetricSumEmitSchema }),
      ts.robject({ metric_gauge: standaloneMetricGaugeEmitSchema }),
      ts.robject({ metric_histogram: standaloneMetricHistogramEmitSchema }),
      ts.robject({ multi: multiEmitSchema }),
    ]),
  ),
);

export const exprEmitOperatorSchema = ts.exact<ExprEmitOperator>()(
  workflowsDocument.def(
    'ExprEmitOperator',
    ts.robject(
      {
        '@expr/emit': effectOperatorInputSchema(exprEmitPropsSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

export type ExprEmit = { '@expr/emit': EffectInput<ExprEmitProps> };
export const exprEmitSchema = ts.exact<ExprEmit>()(
  workflowsDocument.def(
    'ExprEmit',
    ts.robject(
      { '@expr/emit': effectInputSchema(exprEmitPropsSchema) },
      { additionalProperties: false },
    ),
  ),
);
