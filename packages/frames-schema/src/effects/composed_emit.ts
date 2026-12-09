import type { InternedMark, MarkedFields, MarkedVariants } from '@noemata/sql/interned_mark.ts';
import type { QueryFragmentObject, QueryIdentifierObject } from '@noemata/sql/query_fragment.ts';
import type { QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type { QueryValueExpressionText } from '@noemata/sql/structured_query.ts';
import type {
  EmitBodyValue,
  EmitRowControls,
  EmitSeverity,
  MetricEmitFields,
} from '@noemata/frames-schema/effects/emit_schema.ts';

/**
 * A runtime-composed lookup whose descriptor can cross worker boundaries.
 */
export interface EmitLookupValue {
  /** A serializable lookup over one projected column. */
  lookup: { column: string; values: Readonly<Record<string, string>>; fallback: string };
}

/**
 * A query expression over the emitting row's columns, projected by the
 * emit's own query as a pre-built node, so it plans in memory like an
 * identifier read. Only the runtime composes it, for a value the query
 * language spells (the ISO string of a temporal column); the authored
 * surface spells SQL text.
 */
export interface EmitExpressionValue {
  expression: QueryExpressionNode;
}

/**
 * The run's workflow ref followed by `suffix`, which the delivery reads from
 * the emit's identity. Only the runtime composes it, so the emits of a
 * detection don't depend on the ref of the run.
 */
export interface EmitWorkflowRefValue {
  workflow_ref: { suffix: string };
}

/**
 * The value vocabulary of a runtime-composed emit: the authored
 * {@link EmitBodyValue} (a literal, SQL, or a Handlebars template rendered
 * in memory over the columns it names) plus three internal forms —
 * `{ identifier: … }` reads one column by name (no SQL text, so any column
 * name stays on the in-memory planner), {@link EmitExpressionValue} projects
 * a query node, and {@link EmitLookupValue} looks up projected values in
 * memory. Generated emits use these instead of generated SQL: SQL is
 * dialect-specific and sends the projection to the database, so it is
 * reserved for what the user authored.
 */
export type ComposedEmitValue =
  | EmitBodyValue
  | QueryIdentifierObject
  | EmitExpressionValue
  | EmitLookupValue
  | EmitWorkflowRefValue
  | {
      conditional: { where: string; value: ComposedEmitValue; otherwise: ComposedEmitValue | null };
    };

/**
 * A row predicate of a runtime-composed emit: authored SQL text, or a query
 * node the runtime composed from authored and generated predicates.
 */
export type ComposedEmitWhere = QueryValueExpressionText | EmitExpressionValue;

/**
 * A metric kind's numeric and time positions over the composed vocabulary:
 * the authored form is bare SQL text, and generated emits read columns or
 * compute in memory.
 */
export type ComposedMetricValue =
  QueryValueExpressionText | QueryIdentifierObject | EmitExpressionValue | EmitLookupValue;

/** {@link import('@noemata/frames-schema/effects/emit_schema.ts').EmitRowContext} over the composed value vocabulary. */
export interface ComposedEmitRowContext {
  where?: ComposedEmitWhere;
  time?: ComposedEmitValue;
  attributes?: Record<string, ComposedEmitValue>;
  resource_attributes?: Record<string, ComposedEmitValue>;
  service_name?: ComposedEmitValue;
}

/** {@link import('@noemata/frames-schema/effects/emit_schema.ts').LogEmit} over the composed value vocabulary. */
export interface ComposedLogEmit extends ComposedEmitRowContext {
  event_name?: string;
  severity?: EmitSeverity | QueryFragmentObject | QueryIdentifierObject | EmitLookupValue;
  body?: ComposedEmitValue;
  id?: QueryFragmentObject | QueryIdentifierObject | EmitExpressionValue;
}

/** {@link import('@noemata/frames-schema/effects/emit_schema.ts').MetricSumEmit} over the composed value vocabulary. */
export interface ComposedMetricSumEmit extends ComposedEmitRowContext, MetricEmitFields {
  value: ComposedMetricValue;
  start_time?: ComposedMetricValue;
}

/** {@link import('@noemata/frames-schema/effects/emit_schema.ts').MetricGaugeEmit} over the composed value vocabulary. */
export interface ComposedMetricGaugeEmit extends ComposedEmitRowContext, MetricEmitFields {
  value: ComposedMetricValue;
}

/** {@link import('@noemata/frames-schema/effects/emit_schema.ts').MetricHistogramEmit} over the composed value vocabulary. */
export interface ComposedMetricHistogramEmit extends ComposedEmitRowContext, MetricEmitFields {
  count: ComposedMetricValue;
  sum: ComposedMetricValue;
  start_time?: ComposedMetricValue;
}

/** One emit kind over the composed value vocabulary. */
export type ComposedEmitKind =
  | { log: ComposedLogEmit }
  | { metric_sum: ComposedMetricSumEmit }
  | { metric_gauge: ComposedMetricGaugeEmit }
  | { metric_histogram: ComposedMetricHistogramEmit };

/**
 * What {@link planEmit} accepts: the authored `ExprEmitProps` widened to the
 * composed value vocabulary. Authored props are assignable as-is.
 */
export type ComposedEmitProps =
  | { log: ComposedLogEmit & EmitRowControls }
  | { metric_sum: ComposedMetricSumEmit & EmitRowControls }
  | { metric_gauge: ComposedMetricGaugeEmit & EmitRowControls }
  | { metric_histogram: ComposedMetricHistogramEmit & EmitRowControls }
  | { multi: ComposedEmitRowContext & EmitRowControls & { events: ComposedEmitKind[] } };

/** A value in any position of a composed emit. */
type ComposedValue =
  | ComposedEmitValue
  | ComposedEmitWhere
  | ComposedMetricValue
  | NonNullable<ComposedLogEmit['severity']>
  | NonNullable<ComposedLogEmit['id']>;

/** The forms of a composed value that hold a literal, text, a column name or a lookup table. */
type TextValue =
  | { literal: string | number | boolean }
  | { handlebars: string }
  | QueryIdentifierObject
  | EmitLookupValue
  | EmitWorkflowRefValue;

/**
 * Accepts a form that holds no node. A form added to {@link ComposedValue}
 * does not compile at the call in {@link markComposedValue} until a branch
 * of that function takes it.
 */
function holdsText(_value: TextValue): void {}

/**
 * Passes the expression of `value` to `mark`, the values of a conditional,
 * and the parameter values of SQL text, which have any type and which the
 * mark walks. A string, a number, a boolean, `null` and `undefined` hold no
 * node.
 */
function markComposedValue(
  value:
    | MarkedVariants<
        ComposedValue,
        {
          literal: 'skip';
          sql: 'skip';
          parameters: 'mark';
          handlebars: 'skip';
          identifier: 'skip';
          expression: 'mark';
          lookup: 'skip';
          workflow_ref: 'skip';
          conditional: 'mark';
        }
      >
    | null
    | undefined,
  mark: InternedMark,
): void {
  if (typeof value !== 'object' || value === null) {
    return;
  }
  if ('expression' in value) {
    mark.node(value.expression);
  } else if ('conditional' in value) {
    markComposedValue(value.conditional.value, mark);
    markComposedValue(value.conditional.otherwise, mark);
  } else if ('sql' in value) {
    if (value.parameters !== undefined) {
      mark.value(value.parameters);
    }
  } else {
    holdsText(value);
  }
}

/** {@link markComposedValue} of each value of `values`. */
function markComposedValues(
  values: Readonly<Record<string, ComposedEmitValue>> | undefined,
  mark: InternedMark,
): void {
  for (const name in values) {
    markComposedValue(values[name], mark);
  }
}

/** What a mark does with the row controls: authored ordering and a number. */
interface RowControlMarks {
  order_by: 'skip';
  limit: 'skip';
}

/** What a mark does with the descriptor of a metric: strings. */
interface MetricFieldMarks {
  name: 'skip';
  description: 'skip';
  unit: 'skip';
}

/** The fields that the emit type `T` adds to the row context, which {@link markRowContext} passes. */
type OwnFields<T> = Omit<T, keyof ComposedEmitRowContext>;

/** Passes each value of the row context `context` to `mark`. */
function markRowContext(
  {
    where,
    time,
    attributes,
    resource_attributes: resourceAttributes,
    service_name: serviceName,
  }: MarkedFields<
    ComposedEmitRowContext,
    {
      where: 'mark';
      time: 'mark';
      attributes: 'mark';
      resource_attributes: 'mark';
      service_name: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  markComposedValue(where, mark);
  markComposedValue(time, mark);
  markComposedValues(attributes, mark);
  markComposedValues(resourceAttributes, mark);
  markComposedValue(serviceName, mark);
}

/** Passes the severity, the body and the id of a log emit to `mark`. The event name is a string. */
function markLogFields(
  {
    severity,
    body,
    id,
  }: MarkedFields<
    OwnFields<ComposedLogEmit & EmitRowControls>,
    RowControlMarks & { event_name: 'skip'; severity: 'mark'; body: 'mark'; id: 'mark' }
  >,
  mark: InternedMark,
): void {
  markComposedValue(severity, mark);
  markComposedValue(body, mark);
  markComposedValue(id, mark);
}

/** Passes the value and the start time of a sum emit to `mark`. */
function markMetricSumFields(
  {
    value,
    start_time: startTime,
  }: MarkedFields<
    OwnFields<ComposedMetricSumEmit & EmitRowControls>,
    RowControlMarks & MetricFieldMarks & { value: 'mark'; start_time: 'mark' }
  >,
  mark: InternedMark,
): void {
  markComposedValue(value, mark);
  markComposedValue(startTime, mark);
}

/** Passes the value of a gauge emit to `mark`. */
function markMetricGaugeFields(
  {
    value,
  }: MarkedFields<
    OwnFields<ComposedMetricGaugeEmit & EmitRowControls>,
    RowControlMarks & MetricFieldMarks & { value: 'mark' }
  >,
  mark: InternedMark,
): void {
  markComposedValue(value, mark);
}

/** Passes the count, the sum and the start time of a histogram emit to `mark`. */
function markMetricHistogramFields(
  {
    count,
    sum,
    start_time: startTime,
  }: MarkedFields<
    OwnFields<ComposedMetricHistogramEmit & EmitRowControls>,
    RowControlMarks & MetricFieldMarks & { count: 'mark'; sum: 'mark'; start_time: 'mark' }
  >,
  mark: InternedMark,
): void {
  markComposedValue(count, mark);
  markComposedValue(sum, mark);
  markComposedValue(startTime, mark);
}

/** Passes each event of a multi emit to `mark`. */
function markMultiFields(
  {
    events,
  }: MarkedFields<
    OwnFields<Extract<ComposedEmitProps, { multi: unknown }>['multi']>,
    RowControlMarks & { events: 'mark' }
  >,
  mark: InternedMark,
): void {
  for (const event of events) {
    markComposedEmitProps(event, mark);
  }
}

/**
 * Passes the expressions that the emit `props` holds in its value positions
 * to `mark`: those of the row context, then those of the fields of its kind.
 * Generated emits hold query nodes there; authored emits hold SQL text.
 */
export function markComposedEmitProps(
  props: MarkedVariants<
    ComposedEmitProps | ComposedEmitKind,
    {
      log: 'mark';
      metric_sum: 'mark';
      metric_gauge: 'mark';
      metric_histogram: 'mark';
      multi: 'mark';
    }
  >,
  mark: InternedMark,
): void {
  if ('log' in props) {
    markRowContext(props.log, mark);
    markLogFields(props.log, mark);
  } else if ('metric_sum' in props) {
    markRowContext(props.metric_sum, mark);
    markMetricSumFields(props.metric_sum, mark);
  } else if ('metric_gauge' in props) {
    markRowContext(props.metric_gauge, mark);
    markMetricGaugeFields(props.metric_gauge, mark);
  } else if ('metric_histogram' in props) {
    markRowContext(props.metric_histogram, mark);
    markMetricHistogramFields(props.metric_histogram, mark);
  } else {
    markRowContext(props.multi, mark);
    markMultiFields(props.multi, mark);
  }
}
