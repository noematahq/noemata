import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { QueryMeasure } from '@noemata/sql/query_measure.ts';
import {
  QueryMeasureNode,
  type CachedQuery,
  type QueryExpressionNode,
} from '@noemata/sql/query_node.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { ViewMeasure } from './measure.ts';

/** The measure fields that hold SQL text. */
export const MEASURE_SQL_FIELDS = [
  'value',
  'where',
  'buckets',
  'bounds',
  'sum',
  'min',
  'max',
] as const;

/** A measure field that holds SQL text. */
export type MeasureSQLField = (typeof MEASURE_SQL_FIELDS)[number];

/** The measure fields that name another scalar of the table. */
const REFERENCE_FIELDS = ['of', 'good', 'total'] as const;

/** An authored view measure as the payload of a measure node. */
export class ViewMeasureDefinition extends QueryMeasure {
  readonly definition: ViewMeasure;
  /** The JSON pointer of the measure in the document that authored it. */
  readonly pointer: string;
  #operands: Map<string, QueryExpressionNode> | undefined;
  /** The builders of the document that authored the measure. A private field, so that a comparison of two measures does not compare tables. */
  readonly #cached: CachedQuery;

  constructor(definition: ViewMeasure, pointer: string, cached: CachedQuery) {
    super();
    this.definition = definition;
    this.pointer = pointer;
    this.#cached = cached;
  }

  /**
   * Returns SQL fields as interned expressions and scalar references as
   * identifiers. Each operand records its pointer below the measure. Builds
   * the operands on first read.
   */
  override get operands(): QueryExpressionNode[] {
    return [...this.#fields().values()];
  }

  /**
   * The node of the SQL field `field`, or `undefined` when the measure does not
   * declare it. The same node on every read, so lowering embeds the authored
   * text with its document position and facts.
   */
  operand(field: MeasureSQLField): QueryExpressionNode | undefined {
    return this.#fields().get(field);
  }

  static is(value: unknown): value is ViewMeasureDefinition {
    return value instanceof ViewMeasureDefinition;
  }

  /** Passes the operands to `mark` when a read has built them. */
  override markInterned(mark: InternedMark): void {
    mark.value(this.#operands);
  }

  #fields(): Map<string, QueryExpressionNode> {
    if (this.#operands === undefined) {
      const { type: kind, value: body } = fromExternalVariant(this.definition);
      const fields: Partial<Record<string, unknown>> = { ...body };
      const operands = new Map<string, QueryExpressionNode>();
      const cached = this.#cached;
      const { uncached } = cached.layer;
      const add = (field: string, node: QueryExpressionNode) => {
        operands.set(field, uncached.authored(node, `${this.pointer}/${kind}/${field}`));
      };
      for (const field of MEASURE_SQL_FIELDS) {
        const text = fields[field];
        if (typeof text === 'string') {
          add(field, cached.syntax.expression(text));
        }
      }
      for (const field of REFERENCE_FIELDS) {
        const name = fields[field];
        if (typeof name === 'string') {
          add(field, uncached.ident(name));
        }
      }
      this.#operands = operands;
    }
    return this.#operands;
  }
}

/** A measure node carrying an authored view measure. */
export type ViewMeasureNode = QueryMeasureNode<ViewMeasureDefinition>;

/**
 * The node of an authored measure at `pointer`. The table of `cached`, the
 * builders of the document that authored the measure, interns the leaf of
 * each SQL field on the first read of the operands.
 */
export function measureNode(
  cached: CachedQuery,
  measure: ViewMeasure,
  pointer: string,
): ViewMeasureNode {
  return cached.layer.uncached.measure(new ViewMeasureDefinition(measure, pointer, cached));
}

/** Whether `node` is a measure node carrying an authored view measure. */
export function isViewMeasureNode(node: unknown): node is ViewMeasureNode {
  return QueryMeasureNode.is(node) && ViewMeasureDefinition.is(node.body.measure);
}

/** The authored measure a measure node carries. */
export function viewMeasureOf(node: ViewMeasureNode): ViewMeasure {
  return node.body.measure.definition;
}
