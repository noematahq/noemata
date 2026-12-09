import {
  queryColumnIdentifierTextSchema,
  queryValueExpressionSchema,
} from '@noemata/sql/query_fragment.ts';
import { queryValueExpressionTextSchema } from '@noemata/sql/structured_query.ts';
import type { QueryValueExpression } from '@noemata/sql/query_fragment.ts';
import type { Definition, Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import {
  expressibleStringSchema,
  type ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blocksDocument } from '../../../schema_documents.ts';
import type { Expression } from '../expressions/index.ts';
import { expressionSchema } from '../expressions/index.ts';
import { blockSchemaRef } from './block_schema_ref.ts';
import { blockTextSchema, type BlockText } from './text/text_schema.ts';
import type { CellDisplay } from './cell_display.ts';
import { cellDisplayProps } from './cell_display.ts';
import { withBlockSchema, type WithBlock } from './with_block.ts';

/**
 * Props shared by every cell-column variant — the column vocabulary
 * `@block/table` and `@block/kv` have in common, so a column definition means
 * the same thing in both.
 */
export interface CellColumnCommon {
  /** Result column used for sorting, filter actions, and default title or format on non-value cells. */
  column?: string;
}

/** The base props of a `@block/kv` column. */
export interface CellColumnBase extends CellColumnCommon {
  /** Key-value row label. Value columns default to their declared label, then column name. */
  title?: ExpressibleString;
}

/** The base props of a `@block/table` column. */
export interface TableColumnBase extends CellColumnCommon {
  /**
   * Header text, or a `@block/text` rendered as the header. Value columns
   * default to their declared label, then column name. Filter pills and the
   * column selector use the text of a `@block/text` title.
   */
  title?: ExpressibleString | BlockText;
  /** Explanation shown in a tooltip on an info icon after the header text. */
  description?: ExpressibleString;
  /**
   * The column's key, for state that refers to columns by name
   * (`displayed_columns`) and for the output alias a computed `value` is
   * projected under. Defaults to the `value` text on a value column, then to
   * `column`, then to a literal `title`, then to the column's position.
   */
  id?: string;
}

/**
 * A column that displays a value. `TValue` is what the `value` slot admits per
 * block: in `@block/table` a SQL value expression (one naming a result column
 * reads it; any other SQL is computed by the database under the column's
 * `id`), in `@block/kv` a record field name or an `@expr/*` expression
 * resolved against the record.
 */
export type CellColumnValue<TValue, TBase extends CellColumnCommon = CellColumnBase> = TBase &
  CellDisplay & {
    value: TValue;
    /**
     * Optional per-row supplementary text rendered as a smaller, muted line
     * below the cell value. Takes the same shape as `value`. Presence on any
     * column bumps `@block/table`'s default `row_height` from `'1'` to `'1.5'`
     * when the table leaves `row_height` at `'auto'`.
     */
    subtitle?: TValue;
  };

/** A column that renders a Handlebars template against the row's fields. */
type CellColumnTemplate<TBase extends CellColumnCommon = CellColumnBase> = TBase & {
  template: string;
};

/**
 * A column whose cell is an arbitrary child block (badge, link, code, …),
 * rendered with the row's fields bound in context. The block owns its
 * rendering, so `format` / `color` do not apply.
 */
export type CellColumnBlock<TBase extends CellColumnCommon = CellColumnBase> = WithBlock<
  TBase,
  Block
>;

/**
 * Progressive column definition, shared by `@block/table` and `@block/kv`:
 * - `string` — column identifier shorthand (title + format auto-derived)
 * - `CellColumnValue` — a value (see {@link CellColumnValue} for what `TValue`
 *   admits per block)
 * - `CellColumnTemplate` — Handlebars template rendered against the row
 * - `CellColumnBlock` — arbitrary child block rendered as the cell
 */
export type CellColumn<TValue, TBase extends CellColumnCommon = CellColumnBase> =
  string | CellColumnValue<TValue, TBase> | CellColumnTemplate<TBase> | CellColumnBlock<TBase>;

/** `@block/table`'s column: `value` and `subtitle` are SQL value expressions. */
export type TableColumn = CellColumn<QueryValueExpression, TableColumnBase>;

/** `@block/table`'s value column. */
export type TableColumnValue = CellColumnValue<QueryValueExpression, TableColumnBase>;

/** `@block/kv`'s column: `value` and `subtitle` name a record field or are an `@expr/*` expression. */
export type KVColumn = CellColumn<string | Expression>;

const cellColumnBaseSchema = ts.exact<CellColumnBase>()(
  blocksDocument.def(
    'CellColumnBase',
    ts.object({ title: expressibleStringSchema, column: queryColumnIdentifierTextSchema }, {}),
  ),
);

const tableColumnBaseSchema = ts.exact<TableColumnBase>()(
  blocksDocument.def(
    'TableColumnBase',
    ts.object(
      {
        title: ts.oneOf([expressibleStringSchema, ts.lazy(() => blockTextSchema)]),
        description: expressibleStringSchema,
        column: queryColumnIdentifierTextSchema,
        id: ts.string(),
      },
      {},
    ),
  ),
);

/**
 * The column schema for one block: `name` is the def the union is registered
 * under (its variants are `${name}Value`, `${name}Template`, `${name}Block`),
 * `baseSchema` the props every variant carries, `valueSchema` what the `value`
 * and `subtitle` slots admit.
 */
function createCellColumnSchema<TValue, TBase extends CellColumnCommon>(
  name: string,
  baseSchema: Schema<TBase>,
  valueSchema: Schema<TValue>,
  shorthandSchema: Schema<string>,
): Definition<CellColumn<TValue, TBase>> {
  const valueColumnSchema: Schema<CellColumnValue<TValue, TBase>> = blocksDocument.def(
    `${name}Value`,
    ts.allOf([
      baseSchema,
      ts.object(
        {
          value: valueSchema,
          subtitle: valueSchema,
          ...cellDisplayProps,
        },
        { required: ['value'] },
      ),
    ]),
  );
  const templateColumnSchema: Schema<CellColumnTemplate<TBase>> = blocksDocument.def(
    `${name}Template`,
    ts.allOf([baseSchema, ts.robject({ template: ts.string() })]),
  );
  // The base def is passed directly: `withBlockSchema` unwraps it to the flat
  // object and promotes its *properties* into the block-variant composition (an
  // `allOf` wrapper would hide them).
  const blockColumnSchema: Schema<CellColumnBlock<TBase>> = withBlockSchema(
    `${name}Block`,
    baseSchema,
    blockSchemaRef,
  );
  return blocksDocument.def(
    name,
    ts.oneOf([shorthandSchema, valueColumnSchema, templateColumnSchema, blockColumnSchema]),
  );
}

// The exactness checks sit on the instances: a struct-equality check over a
// free type parameter cannot be evaluated inside the factory.
export const tableColumnSchema = ts.exact<TableColumn>()(
  createCellColumnSchema(
    'TableColumn',
    tableColumnBaseSchema,
    queryValueExpressionSchema,
    queryValueExpressionTextSchema,
  ),
);

export const kvColumnSchema = ts.exact<KVColumn>()(
  createCellColumnSchema(
    'KVColumn',
    cellColumnBaseSchema,
    ts.oneOf([queryColumnIdentifierTextSchema, ts.lazy(() => expressionSchema)]),
    queryColumnIdentifierTextSchema,
  ),
);

/**
 * A normalized table column whose `title` is the string it resolved to — what
 * the table reducer hands downstream, since a header and a filter pill's label
 * are plain text.
 *
 * An intersection, not an `Omit` rewrite: `CellColumnBlock` is a `WithBlock`
 * union with a member per block variant, and distributing `Omit` over it
 * explodes. Intersecting narrows `title` to `ExpressibleString & string` while
 * leaving every variant — and so `'value' in col` — intact.
 */
export type DisplayedCellColumn = Exclude<TableColumn, string> & { title?: string };

/**
 * Normalize a string shorthand into a value column. Both blocks admit a string
 * `value`, which is what the shorthand stands for, so the cast only names the
 * variant the shorthand becomes.
 */
export function normalizeCellColumn<TColumn extends CellColumn<unknown, CellColumnCommon>>(
  column: TColumn,
): Exclude<TColumn, string> {
  if (typeof column === 'string') {
    return { value: column } as Exclude<TColumn, string>;
  }
  return column as Exclude<TColumn, string>;
}

/**
 * The record field a `@block/kv` cell's `title`/`format` defaults are read
 * from: the field the cell displays (a string `value`), else the `column`
 * identity. A cell that renders an expression, a template, or a block displays
 * no single field, so `column` is the only name it can take its presentation
 * from; `undefined` when it names none. `@block/table` resolves its own key
 * (`tableColumnPresentationKey`), since its `value` may be computed SQL.
 */
export function kvColumnPresentationKey(column: Exclude<KVColumn, string>): string | undefined {
  if ('value' in column && typeof column.value === 'string') {
    return column.value;
  }
  return column.column;
}
