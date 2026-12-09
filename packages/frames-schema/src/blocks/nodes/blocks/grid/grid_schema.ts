import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type { ExpressibleNumber } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleNumberSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ExpressibleRows, ExpressibleSize } from '../constants.ts';
import { expressibleRowsSchema, expressibleSizeSchema } from '../constants.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/**
 * A grid item entry — combines optional positioning props with
 * a child block via `WithBlock`. Positioning is optional; CSS
 * grid auto-places items that omit `x`/`y`.
 */
export type BlockGridItemEntry = WithBlock<BlockGridItemPlacement, Block>;

/** The position and spans of a grid item. */
export type BlockGridItemPlacement = {
  x?: number;
  y?: number;
  cols?: number;
  rows?: number;
};

/** Structured props for `@block/grid`. */
export type BlockGridProps = BlockGridLayoutProps & {
  items: BlockGridItemEntry[];
};

/** The layout props of `@block/grid`: every prop except `items`. */
export type BlockGridLayoutProps = {
  cols?: ExpressibleNumber;
  gap?: ExpressibleSize;
  /** Fixed row height as a row count, such as `'26r'`. Defaults to 26 rows. */
  row_height?: ExpressibleRows;
  /** Default column span for items that omit `cols` (defaults to 1). */
  default_cols?: ExpressibleNumber;
  /** Default row span for items that omit `rows` (defaults to 2). */
  default_rows?: ExpressibleNumber;
  /**
   * Whether the column count drops in a narrow container (defaults to `true`).
   *
   * The collapse is right for page layout, where a panel squeezed past legible
   * width should get a whole row instead. It is wrong for a grid whose *shape*
   * is the point — a matrix of compact sparklines, a keypad — which reads as a
   * single stacked column the moment its container is small. Set `false` there
   * and the grid renders `cols` columns at every width.
   */
  collapse?: boolean;
};

/** Full input for `@block/grid`. Array shorthand accepted. */
export type BlockGridInput = BlockGridProps | BlockGridItemEntry[];

export type BlockGrid = {
  '@block/grid': BlockGridInput;
};

const blockGridItemEntrySchema: Schema<BlockGridItemEntry> = withBlockSchema(
  'BlockGridItemEntry',
  ts.object({
    x: ts.number(),
    y: ts.number(),
    cols: ts.number(),
    rows: ts.number(),
  }),
  ts.lazy(() => blockSchema),
);

/** Schema fields for {@link BlockGridLayoutProps}. */
const blockGridLayoutSchemaFields: {
  [K in keyof Required<BlockGridLayoutProps>]: Schema<NonNullable<BlockGridLayoutProps[K]>>;
} = {
  cols: expressibleNumberSchema,
  gap: expressibleSizeSchema,
  row_height: expressibleRowsSchema,
  default_cols: expressibleNumberSchema,
  default_rows: expressibleNumberSchema,
  collapse: ts.boolean(),
};

/** Schema for {@link BlockGridLayoutProps}. */
export const blockGridLayoutSchema = ts.exact<BlockGridLayoutProps>()(
  blocksDocument.def('BlockGridLayoutProps', ts.object(blockGridLayoutSchemaFields)),
);

const blockGridPropsSchema = ts.exact<BlockGridProps>()(
  blocksDocument.def(
    'BlockGridProps',
    ts.object(
      {
        items: ts.array(blockGridItemEntrySchema),
        ...blockGridLayoutSchemaFields,
      },
      { required: ['items'], additionalProperties: false },
    ),
  ),
);

const blockGridInputSchema = ts.exact<BlockGridInput>()(
  blocksDocument.def(
    'BlockGridInput',
    ts.oneOf([ts.array(blockGridItemEntrySchema), blockGridPropsSchema]),
  ),
);

export const blockGridSchema = ts.exact<BlockGrid>()(
  blocksDocument.def(
    'BlockGrid',
    ts.robject({
      '@block/grid': blockGridInputSchema,
    }),
  ),
);
