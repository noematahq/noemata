import type { QueryBuilder, QueryExpressionNode } from '@noemata/sql/query_node.ts';
import type {
  DynamicQuerySelectItem,
  QueryOrderByClause,
  QueryValueExpressionText,
} from '@noemata/sql/structured_query.ts';
import { aliasedSelectItem } from '@noemata/sql/structured_query.ts';
import { EXTRACT_EVENT_NAME } from '@noemata/frames-schema/workflows/records/record_names.ts';
import type { EmitRowControls, EmitSeverity } from '@noemata/frames-schema/effects/emit_schema.ts';
import {
  type ComposedEmitValue,
  type ComposedMetricValue,
  type ComposedEmitRowContext,
  type ComposedEmitKind,
  type ComposedEmitProps,
  type ComposedEmitWhere,
  type EmitExpressionValue,
} from '@noemata/frames-schema/effects/composed_emit.ts';
import { extractKeysFromTemplate } from '../blocks/nodes/expressions/handlebars/handlebars_compiler.ts';
import { EmitConfigError } from './effect_errors.ts';
import { freezeEmitChildren } from './immutable_emit_children.ts';

/**
 * One planned value position. External variant: a `literal` is the same
 * value on every record and never touches the query; a `workflowRef` is the
 * run's workflow ref followed by a suffix, read from the emit's identity
 * when the records are built; an `alias` was
 * projected under that name and reads per row. Lookup and handlebars descriptors
 * evaluate in the delivery worker over their projected aliases.
 */
export type PlannedValue =
  | { conditional: { alias: string; value: PlannedValue; otherwise: PlannedValue | null } }
  | { literal: string | number | boolean }
  | { workflowRef: { suffix: string } }
  | { alias: string }
  | { lookup: { alias: string; values: Readonly<Record<string, string>>; fallback: string } }
  | { handlebars: string; columns: Record<string, string> };

/** The prefix of the aliases an emit projection projects its values under, followed by the item's position. */
const EMIT_ALIAS_PREFIX = '__e';

/** A composed emit value reading the column `name` off the emitting row. */
export const read = (name: string): ComposedEmitValue => ({ identifier: name });

/** The per-row context every child plan carries, whatever its kind. */
interface EmitChildContextPlan {
  time: PlannedValue | null;
  whereAlias: string | null;
  /** Attribute name → planned value. */
  attributes: Record<string, PlannedValue>;
  /** Resource attribute name → planned value; `null` when no resource identity is authored. */
  resources: Record<string, PlannedValue> | null;
}

/** One planned log child, with the aliases its projected values read from. */
export interface LogEmitChildPlan extends EmitChildContextPlan {
  eventName: string;
  /** The constant severity, or `null` when {@link severityValue} reads it per row. */
  severity: EmitSeverity | null;
  severityValue: PlannedValue | null;
  body: PlannedValue | null;
  idAlias: string | null;
}

type MetricEmitSignal = 'metric_sum' | 'metric_gauge' | 'metric_histogram';

/** One planned metric child — the descriptor plus its per-row readings. */
export interface MetricEmitChildPlan extends EmitChildContextPlan {
  signal: MetricEmitSignal;
  name: string;
  description: string | null;
  unit: string | null;
  /** The reading, on `metric_sum` and `metric_gauge`; `null` on `metric_histogram`. */
  value: PlannedValue | null;
  /** `metric_histogram` only. */
  count: PlannedValue | null;
  sum: PlannedValue | null;
  /** The interval start (`metric_sum`/`metric_histogram`); `null` = the occurrence window's start. */
  startTime: PlannedValue | null;
}

export type EmitChildPlan = { log: LogEmitChildPlan } | { metric: MetricEmitChildPlan };

export interface EmitPlan {
  /** The projection items; a composed `{ expression }` value contributes a pre-built node. */
  select: DynamicQuerySelectItem<never, QueryExpressionNode>[];
  where: QueryValueExpressionText | QueryExpressionNode | undefined;
  orderBy: QueryOrderByClause | undefined;
  limit: number | undefined;
  /** Immutable record instructions owned by this plan. */
  children: readonly EmitChildPlan[];
}

/**
 * `predicate` as a composed row predicate, combined with `where` by `AND`
 * when `where` is present. The predicates are a detection emit's, which its
 * document and settings fix.
 */
export function andWhere(
  build: QueryBuilder,
  predicate: QueryExpressionNode,
  where: ComposedEmitWhere | undefined,
): EmitExpressionValue {
  return {
    expression:
      where === undefined
        ? predicate
        : build.binary(
            predicate,
            { and: {} },
            typeof where === 'string' ? build.valueExpression(where) : where.expression,
          ),
  };
}

/** The SQL text or the query node of a composed row predicate. */
function whereValue(where: ComposedEmitWhere): QueryValueExpressionText | QueryExpressionNode {
  return typeof where === 'string' ? where : where.expression;
}

/** The kind's inner object — the shared row context every arm extends. */
function kindBody(kind: ComposedEmitKind): ComposedEmitRowContext {
  if ('log' in kind) {
    return kind.log;
  }
  if ('metric_sum' in kind) {
    return kind.metric_sum;
  }
  if ('metric_gauge' in kind) {
    return kind.metric_gauge;
  }
  return kind.metric_histogram;
}

/**
 * Fold the props into one projection query plan: the base row controls, and
 * per child every `{ sql: … }` value, narrowing `where`, and in-memory
 * column dependency as an aliased select item — literals plan as constants
 * and enter no query, `{ identifier: … }` / compute / handlebars
 * dependencies project as plain identifier reads, which the engine's
 * in-memory planner serves, and an `{ expression: … }` value projects its
 * node. Aliases go through {@link aliasedSelectItem} —
 * attribute names come from data, so a name spelling a value-expression key
 * or a SQL literal is quoted, never parsed.
 */
export function planEmit(props: ComposedEmitProps): EmitPlan {
  const children: ComposedEmitKind[] = 'multi' in props ? props.multi.events : [props];
  const base: ComposedEmitRowContext & EmitRowControls =
    'multi' in props ? props.multi : kindBody(props);

  const select: DynamicQuerySelectItem<never, QueryExpressionNode>[] = [];
  const columns = new Set<string>();
  const plans: EmitChildPlan[] = [];
  // An alias names its position only, so emits that differ in their
  // attribute names project the same items; the child plans map aliases to
  // attributes.
  const alias = () => `${EMIT_ALIAS_PREFIX}${select.length}`;

  children.forEach((kind) => {
    const child = kindBody(kind);
    const project = (expression: QueryValueExpressionText) => {
      const name = alias();
      select.push(aliasedSelectItem(name, expression));
      return name;
    };
    // An identifier is read under the column's own name, projected once.
    const projectIdentifier = (column: string) => {
      if (!columns.has(column)) {
        columns.add(column);
        select.push(aliasedSelectItem(column, { identifier: column }));
      }
      return column;
    };
    const projectNode = (node: QueryExpressionNode) => {
      const name = alias();
      select.push(aliasedSelectItem<never, QueryExpressionNode>(name, node));
      return name;
    };
    const value = (authored: ComposedEmitValue | undefined): PlannedValue | null => {
      if (authored === undefined) {
        return null;
      }
      if (typeof authored !== 'object') {
        return { literal: authored };
      }
      if ('conditional' in authored) {
        return {
          conditional: {
            alias: project(authored.conditional.where),
            value: value(authored.conditional.value)!,
            otherwise: value(authored.conditional.otherwise ?? undefined),
          },
        };
      }
      if ('literal' in authored) {
        return { literal: authored.literal };
      }
      if ('workflow_ref' in authored) {
        return { workflowRef: { suffix: authored.workflow_ref.suffix } };
      }
      if ('identifier' in authored) {
        return { alias: projectIdentifier(authored.identifier) };
      }
      if ('expression' in authored) {
        return { alias: projectNode(authored.expression) };
      }
      if ('lookup' in authored) {
        return {
          lookup: {
            alias: projectIdentifier(authored.lookup.column),
            values: { ...authored.lookup.values },
            fallback: authored.lookup.fallback,
          },
        };
      }
      if ('handlebars' in authored) {
        // The template names its inputs: project each referenced column by
        // name (a plain identifier read, so an otherwise-literal emit stays
        // on the in-memory planner) and render in memory per row.
        const columns = Object.fromEntries(
          extractKeysFromTemplate(authored.handlebars).map((key) => [key, projectIdentifier(key)]),
        );
        return { handlebars: authored.handlebars, columns };
      }
      return { alias: project(authored.sql) };
    };
    /** A metric numeric/time position: bare text is SQL, the rest is the composed vocabulary. */
    const metricValue = (authored: ComposedMetricValue): PlannedValue =>
      typeof authored === 'string' ? { alias: project(authored) } : value(authored)!;
    const valueMap = (entries: Record<string, ComposedEmitValue>): Record<string, PlannedValue> =>
      Object.fromEntries(
        Object.entries(entries).map(([name, authored]) => [name, value(authored)!]),
      );

    const resourceEntries: Record<string, ComposedEmitValue> = {
      ...base.resource_attributes,
      ...(base.service_name !== undefined && { 'service.name': base.service_name }),
      ...child.resource_attributes,
      ...(child.service_name !== undefined && { 'service.name': child.service_name }),
    };
    const authoredResource =
      base.resource_attributes !== undefined ||
      base.service_name !== undefined ||
      child.resource_attributes !== undefined ||
      child.service_name !== undefined;

    const timeAuthored = child.time !== undefined || base.time !== undefined;
    const shared: EmitChildContextPlan = {
      time: value(child.time ?? base.time),
      whereAlias:
        child === base || child.where === undefined
          ? null
          : typeof child.where === 'string'
            ? project(child.where)
            : projectNode(child.where.expression),
      attributes: valueMap({ ...base.attributes, ...child.attributes }),
      resources: authoredResource ? valueMap(resourceEntries) : null,
    };

    if ('log' in kind) {
      const log = kind.log;
      const severity = log.severity ?? 'info';
      plans.push({
        log: {
          ...shared,
          eventName: log.event_name ?? EXTRACT_EVENT_NAME,
          severity: typeof severity === 'string' ? severity : null,
          severityValue: typeof severity === 'string' ? null : value(severity),
          body: value(log.body),
          idAlias:
            log.id === undefined
              ? null
              : 'identifier' in log.id
                ? projectIdentifier(log.id.identifier)
                : 'expression' in log.id
                  ? projectNode(log.id.expression)
                  : project(log.id.sql),
        },
      });
      return;
    }

    const [signal, metric] =
      'metric_sum' in kind
        ? (['metric_sum', kind.metric_sum] as const)
        : 'metric_gauge' in kind
          ? (['metric_gauge', kind.metric_gauge] as const)
          : (['metric_histogram', kind.metric_histogram] as const);
    const startTime = 'start_time' in metric ? metric.start_time : undefined;
    if (signal !== 'metric_gauge' && timeAuthored && startTime === undefined) {
      throw new EmitConfigError(
        `${signal} "${metric.name}": start_time is required when time is authored, so per-row point times never produce overlapping delta intervals.`,
      );
    }
    plans.push({
      metric: {
        ...shared,
        signal,
        name: metric.name,
        description: metric.description ?? null,
        unit: metric.unit ?? null,
        value: 'value' in metric ? metricValue(metric.value) : null,
        count: 'count' in metric ? metricValue(metric.count) : null,
        sum: 'sum' in metric ? metricValue(metric.sum) : null,
        startTime: startTime === undefined ? null : metricValue(startTime),
      },
    });
  });

  return {
    select,
    where: base.where === undefined ? undefined : whereValue(base.where),
    orderBy: base.order_by,
    limit: base.limit,
    children: freezeEmitChildren(plans),
  };
}
