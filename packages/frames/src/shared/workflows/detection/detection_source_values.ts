import type { InternedMark, MarkedFields } from '@noemata/sql/interned_mark.ts';
import {
  q,
  type QueryAliasedSelectItemNode,
  type QueryNode,
  type QueryBuilder,
} from '@noemata/sql/query_node.ts';
import { rewriteExpression } from '@noemata/sql/compile/rewrite_expression.ts';
import type { EmitValue } from '@noemata/frames-schema/effects/emit_schema.ts';
import type { DetectionBase } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { DetectionConfigError } from '@noemata/frames-schema/workflows/detection/detection_errors.ts';
import type { RecommendationDefinition } from '@noemata/frames-schema/workflows/detection/recommendation_schema.ts';
import type { QueryParser } from '@noemata/sql/query_parser.ts';
import type { QueryRenderer } from '@noemata/sql/query_renderer.ts';
import { DETECTION_RESERVED_OUTPUT_COLUMNS } from './detection_columns.ts';
import type { DetectionNode } from './detection_node.ts';

const SOURCE_PROJECTION_PREFIX = 'noemata.internal.source.';

/** One source aggregate the evaluation projects beside the group columns. */
export interface SourceProjection {
  /** The evaluation column the aggregate lands under. */
  name: string;
  /** The aggregate aliased under {@link name}. */
  select: QueryAliasedSelectItemNode;
  /**
   * Whether the variant stores the column with the instance. True for
   * `resource_attributes`, so a transition row for an
   * absent instance keeps its resource. Attributes, bodies, and
   * recommendations read the occurrence's own value.
   */
  carried: boolean;
}

/** Passes the select item of each of `projections` to `mark`. The name is a string. */
export function markSourceProjections(
  projections: readonly MarkedFields<
    SourceProjection,
    { name: 'skip'; select: 'mark'; carried: 'skip' }
  >[],
  mark: InternedMark,
): void {
  for (const { select } of projections) {
    mark.node(select);
  }
}

/** The select items of `projections`. */
export function projectionSelect(
  projections: readonly SourceProjection[],
): QueryAliasedSelectItemNode[] {
  return projections.map((projection) => projection.select);
}

/** The column names of `projections`, or of the carried ones only. */
export function projectionNames(
  projections: readonly SourceProjection[],
  which: 'all' | 'carried' = 'all',
): string[] {
  return projections
    .filter((projection) => which === 'all' || projection.carried)
    .map((projection) => projection.name);
}

/** The authored values of a detection that may read source columns. */
export type SourceValuesDetection = Pick<
  DetectionBase,
  'attributes' | 'resource_attributes' | 'recommend'
> & { alert?: { body?: EmitValue } };

export interface SourceValuesOptions {
  /** The group dimensions' output names. */
  groupBy: readonly string[];
  /** Output columns the variant computes beside the group dimensions (`value`, `misses`, …). */
  outputColumns: readonly string[];
  /**
   * Names of aggregate scalars on the detection's `from` view table. Detection
   * values may read these names, and the evaluation projects them like
   * aggregate calls.
   */
  aggregateScalars: readonly string[];
  /**
   * Whether the variant's evaluation selects projections. `changes` and
   * `burn_rate` evaluate through bucket and window queries that do not, so
   * an aggregate over source columns is a configuration error for them.
   */
  projectable: boolean;
}

/** The authored values rewritten to read evaluation columns, with required projections. */
export interface DetectionSourceValues {
  projections: SourceProjection[];
  attributes: Record<string, EmitValue> | undefined;
  resource_attributes: Record<string, EmitValue> | undefined;
  body: EmitValue | undefined;
  recommend: RecommendationDefinition | undefined;
}

interface Facts {
  /** Reads a source column, an aggregate, or raw SQL. */
  source: boolean;
  /** Reads a group, output, or `alert.*` column. */
  output: boolean;
  aggregate: boolean;
  /** The first source column read directly, for the error message. */
  column: string | undefined;
}

/**
 * Projects aggregate expressions used by detection values and rewrites them
 * to read the projected columns. A bare read of an ungrouped source column
 * raises a configuration error. `build` are the builders of the workflow's
 * definition, whose table keeps the reading of each value's text.
 */
export function detectionSourceValues(
  build: QueryBuilder,
  detection: SourceValuesDetection,
  options: SourceValuesOptions,
  dialect: QueryParser & QueryRenderer,
): DetectionSourceValues {
  const projections: SourceProjection[] = [];
  const output = new Set([
    ...options.groupBy,
    ...options.outputColumns,
    ...DETECTION_RESERVED_OUTPUT_COLUMNS,
  ]);
  const memo = new Map<QueryNode, Facts>();
  function facts(node: QueryNode): Facts {
    const known = memo.get(node);
    if (known !== undefined) {
      return known;
    }
    let computed: Facts;
    if (node.kind === 'identifier') {
      const name = Array.isArray(node.body) ? node.body.join('.') : node.body;
      const isOutput = output.has(name) || name.startsWith('alert.');
      const aggregate = !isOutput && options.aggregateScalars.includes(name);
      computed = {
        source: !isOutput,
        output: isOutput,
        aggregate,
        column: isOutput || aggregate ? undefined : name,
      };
    } else {
      const children = node.children().map(facts);
      const aggregate = node.kind === 'aggregate_call' || children.some((child) => child.aggregate);
      computed = {
        source: aggregate || node.kind === 'syntax' || children.some((child) => child.source),
        output: children.some((child) => child.output),
        aggregate,
        column: children.find((child) => child.column !== undefined)?.column,
      };
    }
    memo.set(node, computed);
    return computed;
  }
  function lower(text: string, carried: boolean): string {
    const parsed = dialect.parseExpressionOrRaw(build, text);
    const whole = facts(parsed);
    if (!whole.aggregate && whole.column !== undefined) {
      throw new DetectionConfigError(
        `"${text}" reads source column "${whole.column}", which the grouped evaluation does not output; aggregate it (for example any(${whole.column})) or add it to group_by.`,
      );
    }
    const before = projections.length;
    const lowered = rewriteExpression(parsed, (candidate, read) => {
      const dependencies = facts(candidate);
      if (!dependencies.source || (dependencies.output && !read.is('aggregate_call'))) {
        return undefined;
      }
      if (!options.projectable) {
        throw new DetectionConfigError(
          `"${dialect.render(candidate).sql}" aggregates source columns, which this detection cannot project; its attributes, resource_attributes, and bodies must read group_by columns. Aggregates over source columns are supported on threshold, appears, disappears, and value_change detections.`,
        );
      }
      const name = `${SOURCE_PROJECTION_PREFIX}${projections.length}`;
      projections.push({
        name,
        select: q.uncached.aliasedSelectItem(
          q.uncached.selectItem(candidate),
          q.uncached.unqualifiedIdentifier(name),
        ),
        carried,
      });
      return q.uncached.ident(name);
    });
    return projections.length === before ? text : dialect.render(lowered).sql;
  }
  const rewrite = (carried: boolean) => {
    const value = <T extends EmitValue | RecommendationDefinition['body']>(item: T): T =>
      typeof item === 'object' && 'sql' in item ? { ...item, sql: lower(item.sql, carried) } : item;
    const map = (entries: Record<string, EmitValue>): Record<string, EmitValue> =>
      Object.fromEntries(Object.entries(entries).map(([key, item]) => [key, value(item)]));
    return { value, map };
  };
  const transient = rewrite(false);
  const stored = rewrite(true);
  const attributes =
    detection.attributes === undefined ? undefined : transient.map(detection.attributes);
  const resourceAttributes =
    detection.resource_attributes === undefined
      ? undefined
      : stored.map(detection.resource_attributes);
  const body =
    detection.alert?.body === undefined ? undefined : transient.value(detection.alert.body);
  const recommendation = detection.recommend;
  const recommend =
    recommendation === undefined
      ? undefined
      : {
          ...recommendation,
          body: transient.value(recommendation.body),
          ...(recommendation.where !== undefined && {
            where: lower(recommendation.where, false),
          }),
          ...(recommendation.attributes !== undefined && {
            attributes: transient.map(recommendation.attributes),
          }),
        };
  return {
    projections,
    attributes,
    resource_attributes: resourceAttributes,
    body,
    recommend,
  };
}

/**
 * {@link detectionSourceValues} of `node`'s authored values under `dialect`,
 * with the node's group dimensions. A detection kind's instance node computes
 * them when it is constructed.
 */
export function detectionNodeSourceValues(
  build: QueryBuilder,
  node: DetectionNode,
  options: Omit<SourceValuesOptions, 'groupBy'>,
  dialect: QueryParser & QueryRenderer,
): DetectionSourceValues {
  return detectionSourceValues(
    build,
    node.sourceValues,
    { ...options, groupBy: node.groupBy.names },
    dialect,
  );
}
