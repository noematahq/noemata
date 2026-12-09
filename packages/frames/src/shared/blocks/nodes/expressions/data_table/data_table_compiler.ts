import type { Observable } from 'rxjs';
import isPlainObject from 'lodash-es/isPlainObject.js';
import { Table as ArrowTable } from '@uwdata/flechette';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { isIterable } from '@noemata/std/is_iterable.ts';
import { Table } from '@noemata/table/table.ts';
import { isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ExpressibleUnknown } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { taggedToQueryExpr } from '@noemata/frames-schema/blocks/nodes/expressions/query/tagged_query.ts';
import type { ExprDataTable } from '@noemata/frames-schema/blocks/nodes/expressions/data_table/data_table_schema.ts';
import { q } from '@noemata/sql/query_node.ts';
import { SELECT_STAR } from '@noemata/sql/query_literals.ts';
import { queryTemplate } from '@noemata/sql/query_template.ts';
import { ExpressionInstance } from '../../../runtime/expressions/expression_instance.ts';
import { ExpressionSlot } from '../../../runtime/expressions/expression_slot.ts';
import { constantSource } from '../../../runtime/expressions/expression_source.ts';
import { Stages } from '../../../runtime/expressions/stages.ts';
import { SwitchedOutput } from '../../../runtime/expressions/switched_output.ts';
import { singleLevelQuery, StructuredNodeQueryNode } from '../query/node_query.ts';
import { QueryPipeline } from '../query/query_pipeline.ts';
import { classifyFrom } from './from_source.ts';

/** Marks an instance that has not received an input. */
const UNSET: unique symbol = Symbol('unset');

/**
 * `SELECT *` over a table reference, the query of every data table that names
 * its source. A reference binds an uncached relation leaf of its name, which
 * the render that names the source builds, and every reference binds the
 * statement that the template's body keeps.
 */
const REFERENCE_QUERY = queryTemplate(
  'statement',
  { context: 'context', relation: 'relation' },
  ({ context, relation }, tq) => tq.select({ items: [SELECT_STAR], from: relation, context }),
);

function isDataTableExpression(value: unknown): value is ExprDataTable {
  if (isExpression(value)) {
    const { type } = fromExternalVariant(value);
    if (type === '@expr/data_table') {
      return true;
    }
  }
  return false;
}

export function toDataTableExpression(value: unknown): ExprDataTable {
  // Already a data-table expression — idempotent, so nested
  // `toDataTableExpression` calls don't double-wrap.
  if (isDataTableExpression(value)) {
    return value;
  }
  const source = classifyFrom(value);
  switch (source.kind) {
    case 'reference':
      // A name resolves as a table reference; wrap in a query so the
      // identifier is bound (view table / CTE / context query) and materialized.
      return {
        '@expr/data_table': singleLevelQuery((context) =>
          REFERENCE_QUERY.bind({ context, relation: q.uncached.syntax.relation(source.name) }),
        ),
      };
    case 'query':
      return { '@expr/data_table': { '@expr/query': source.query } };
    case 'tagged_query':
      // A tagged query composes as a sub-query, but a materialising block
      // renders the whole result, so composing and then evaluating is the same
      // table as running the query outright. Route it through its `@expr/*`
      // form (tag preserved, so a `timeseries_query` still buckets).
      return { '@expr/data_table': taggedToQueryExpr(source.query) };
    case 'expression':
      return { '@expr/data_table': source.expression };
    case 'data':
      return { '@expr/data_table': source.value as ExpressibleUnknown };
  }
}

/**
 * Lift a raw value emitted by the wrapped expression into a {@link Table}.
 *
 * `@expr/data_table` is the canonical entry point for "give me a table
 * from whatever you can find" — it accepts our `Table`, a Flechette
 * `ArrowTable`, an array of row records, a plain `{ col: values[] }`
 * object, an iterable, a primitive (single-cell), or `null`/`undefined`
 * (empty table). Other compilers stay strict via {@link expectTable}.
 */
function liftToDataTable(value: unknown): Table {
  if (value instanceof Table) {
    return value;
  }
  if (value instanceof ArrowTable) {
    return Table.fromArrow(value);
  }
  if (
    typeof value === 'boolean' ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'bigint' ||
    value === null
  ) {
    return Table.fromArrays({ value: [value] });
  }
  if (value === undefined) {
    return Table.fromDocuments([]);
  }
  if (Array.isArray(value)) {
    return Table.fromDocuments(
      value.map((item) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>) : { value: item },
      ),
    );
  }
  if (isPlainObject(value) && Object.keys(value as Record<string, unknown>).length > 0) {
    return Table.fromArrays(
      Object.fromEntries(
        Object.entries(value as Record<string, unknown>).map(([colName, val]) => [
          colName,
          Array.isArray(val) ? val : [val],
        ]),
      ),
    );
  }
  if (isIterable(value)) {
    return Table.fromDocuments(
      Array.from(value as Iterable<unknown>).map((item) =>
        item && typeof item === 'object' ? (item as Record<string, unknown>) : { value: item },
      ),
    );
  }
  throw new TypeError(
    `@expr/data_table: cannot lift value of type ${(value as object).constructor?.name ?? typeof value} into a Table`,
  );
}

/**
 * `@expr/data_table`: the value of its input lifted into a {@link Table}.
 *
 * A table reference (`StructuredNodeQueryNode`) runs as a node query, an
 * expression is evaluated in a child slot, and any other value is lifted
 * as is. Switching between these forms disposes the previous form's query
 * pipeline or slot.
 */
class DataTableExpression extends ExpressionInstance<unknown, Table> {
  readonly output$ = new SwitchedOutput<Table>(this.env.owner);
  private pipeline: QueryPipeline | null = null;
  /** The slot of an expression input and its output lifted into tables, or `null` for another form. */
  private expression: { slot: ExpressionSlot<unknown>; table$: Observable<Table> } | null = null;
  private input: unknown = UNSET;
  private readonly stages = new Stages(this.env);

  next(input: unknown): void {
    if (input === this.input) {
      return;
    }
    if (StructuredNodeQueryNode.is(input)) {
      this.releaseSlot();
      this.pipeline ??= new QueryPipeline(this.env);
      this.pipeline.set(input);
      this.output$.next(this.pipeline.output$);
    } else if (isExpression(input)) {
      this.releasePipeline();
      if (this.expression === null) {
        const slot = new ExpressionSlot<unknown>(this.env);
        this.expression = {
          slot,
          table$: this.stages.map([slot], liftToDataTable),
        };
      }
      this.expression.slot.set(input);
      this.output$.next(this.expression.table$);
    } else {
      this.releasePipeline();
      this.releaseSlot();
      this.output$.next(this.stages.map([constantSource(input)], liftToDataTable));
    }
    this.input = input;
  }

  dispose(): void {
    this.releasePipeline();
    this.releaseSlot();
    this.stages.dispose();
    this.output$.complete();
  }

  private releasePipeline(): void {
    this.pipeline?.dispose();
    this.pipeline = null;
  }

  private releaseSlot(): void {
    this.expression?.slot.dispose();
    this.expression = null;
  }
}

export default DataTableExpression;
