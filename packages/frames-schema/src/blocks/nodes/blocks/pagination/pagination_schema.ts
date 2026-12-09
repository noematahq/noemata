import { ts } from '@noemata/tinyschema';
import {
  expressibleIterableSchema,
  expressibleNumberSchema,
  type Expressible,
  type ExpressibleIterable,
  type ExpressibleNumber,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';
import {
  taggedQueryShape,
  taggedQuerySchema,
  type TaggedQuery,
} from '../../expressions/query/tagged_query.ts';

export type BlockPaginationInput = {
  /**
   * The items to page. A tagged query (`{ "query": … }`) pages in the database
   * with prev/next and no total; any other value is evaluated whole and sliced
   * in memory.
   */
  data: ExpressibleIterable | TaggedQuery;
  /** Writable binding the current page slice is written into. */
  displayed: Expression;
  page_size?: ExpressibleNumber;
  /** Bindable current page index. Omitted → local in-memory state (0). */
  page?: Expressible<number>;
  compact?: boolean;
};

const blockPaginationInputSchema = ts.exact<BlockPaginationInput>()(
  blocksDocument.def(
    'BlockPaginationInput',
    ts.object(
      {
        data: ts.ifThenElse(
          ts.lazy(() => taggedQueryShape),
          ts.lazy(() => taggedQuerySchema),
          expressibleIterableSchema,
        ),
        displayed: ts.lazy(() => expressionSchema),
        page_size: expressibleNumberSchema,
        page: expressibleNumberSchema,
        compact: ts.boolean(),
      },
      { required: ['data', 'displayed'], additionalProperties: false },
    ),
  ),
);

export type BlockPagination = {
  '@block/pagination': BlockPaginationInput;
};

export const blockPaginationSchema = ts.exact<BlockPagination>()(
  blocksDocument.def(
    'BlockPagination',
    ts.robject({
      '@block/pagination': blockPaginationInputSchema,
    }),
  ),
);
