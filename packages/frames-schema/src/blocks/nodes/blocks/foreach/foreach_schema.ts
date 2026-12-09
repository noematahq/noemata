import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleDataTable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleDataTableSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { BlockColumnProps } from '../column/column_schema.ts';
import type { BlockGridItemPlacement, BlockGridLayoutProps } from '../grid/grid_schema.ts';
import { blockGridLayoutSchema } from '../grid/grid_schema.ts';
import { boxStyleSchema, rowLayoutSchema, stackLayoutSchema } from '../layout_options.ts';
import type { BlockRowProps } from '../row/row_schema.ts';
import type { BlockStackProps } from '../stack/stack_schema.ts';
import { asSchema, type As } from '../with_as.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/** The outputs `@block/foreach` can bind for each item: the row and its index. */
export const FOREACH_OUTPUTS = ['row', 'index'] as const;

export type ForeachOutput = (typeof FOREACH_OUTPUTS)[number];

/**
 * The iteration props of every `@block/foreach` variant. Each row of `from`
 * renders the template once.
 */
export type ForeachIteration = {
  /** The rows to iterate: table data, an expression, a tagged query, or a table name. */
  from: ExpressibleDataTable;
  /**
   * Which outputs to bind and their context keys. A string names only the row.
   * Without `as`, the outputs bind under `row` and `index`.
   */
  as?: As<ForeachOutput>;
};

/** The item identity of the `fragment` variant. */
export type ForeachKey = {
  /**
   * The row field whose value identifies an item. An item keeps its block
   * state while a row with its value remains, at any position. The values
   * must be present and distinct. Without `key`, the row index identifies an
   * item.
   */
  key?: string;
};

/** The cell of a `@block/foreach` `grid`: the block to repeat and its spans. */
export type BlockForeachGridItem = WithBlock<Pick<BlockGridItemPlacement, 'cols' | 'rows'>, Block>;

/**
 * Input for `@block/foreach`. The variant names the container the items render
 * in and carries the container's props beside the iteration props.
 *
 * @example
 * ```json
 * {
 *   "@block/foreach": {
 *     "column": {
 *       "from": { "@expr/get_context": "services" },
 *       "as": "service",
 *       "gap": "sm",
 *       "@block/text": { "@expr/handlebars": "{{service.ServiceName}}" }
 *     }
 *   }
 * }
 * ```
 */
export type BlockForeachInput =
  | { column: WithBlock<ForeachIteration & Omit<BlockColumnProps, 'items'>, Block> }
  | { row: WithBlock<ForeachIteration & Omit<BlockRowProps, 'items'>, Block> }
  | { stack: WithBlock<ForeachIteration & Omit<BlockStackProps, 'items'>, Block> }
  | { grid: ForeachIteration & BlockGridLayoutProps & { item: BlockForeachGridItem } }
  | { fragment: WithBlock<ForeachIteration & ForeachKey, Block> };

export type BlockForeach = {
  '@block/foreach': BlockForeachInput;
};

const iterationSchema: Schema<ForeachIteration> = blocksDocument.def(
  'ForeachIteration',
  ts.object(
    { from: expressibleDataTableSchema, as: asSchema(FOREACH_OUTPUTS) },
    { required: ['from'] },
  ),
);

const keySchema: Schema<ForeachKey> = ts.object({ key: ts.string() });

const childBlockSchema = ts.lazy(() => blockSchema);

/** A variant whose template sits beside the iteration props and `base`, inline or under `block`. */
function templateVariant<T>(
  name: string,
  base: Schema<T>,
): Schema<WithBlock<ForeachIteration & T, Block>> {
  return withBlockSchema(name, ts.allOf([iterationSchema, base]), childBlockSchema);
}

const gridItemSchema: Schema<BlockForeachGridItem> = withBlockSchema(
  'BlockForeachGridItem',
  ts.object({ cols: ts.number(), rows: ts.number() }),
  childBlockSchema,
);

export const blockForeachSchema = ts.exact<BlockForeach>()(
  blocksDocument.def(
    'BlockForeach',
    ts.robject({
      '@block/foreach': ts.taggedUnion([
        ts.robject({
          column: templateVariant(
            'BlockForeachColumnProps',
            ts.allOf([boxStyleSchema, stackLayoutSchema]),
          ),
        }),
        ts.robject({
          row: templateVariant('BlockForeachRowProps', ts.allOf([boxStyleSchema, rowLayoutSchema])),
        }),
        ts.robject({
          stack: templateVariant(
            'BlockForeachStackProps',
            ts.allOf([
              boxStyleSchema,
              rowLayoutSchema,
              ts.object({ direction: ts.string(['row', 'column']) }, { required: ['direction'] }),
            ]),
          ),
        }),
        ts.robject({
          grid: ts.allOf(
            [
              iterationSchema,
              blockGridLayoutSchema,
              ts.object({ item: gridItemSchema }, { required: ['item'] }),
            ],
            { unevaluatedProperties: false },
          ),
        }),
        ts.robject({
          fragment: withBlockSchema(
            'BlockForeachFragmentProps',
            ts.allOf([iterationSchema, keySchema]),
            childBlockSchema,
          ),
        }),
      ]),
    }),
  ),
);
