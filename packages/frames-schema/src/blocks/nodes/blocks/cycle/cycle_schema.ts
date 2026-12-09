import { ts } from '@noemata/tinyschema';
import type { ExpressibleIterable } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleIterableSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import { expressionSchema, type Expression } from '../../expressions/index.ts';

export type BlockCycleInput = {
  data: ExpressibleIterable;
  /** Writable binding the current item is written into. */
  displayed: Expression;
};

const blockCycleInputSchema = ts.exact<BlockCycleInput>()(
  blocksDocument.def(
    'BlockCycleInput',
    ts.robject(
      {
        data: expressibleIterableSchema,
        displayed: ts.lazy(() => expressionSchema),
      },
      { additionalProperties: false },
    ),
  ),
);

export type BlockCycle = {
  '@block/cycle': BlockCycleInput;
};

export const blockCycleSchema = ts.exact<BlockCycle>()(
  blocksDocument.def(
    'BlockCycle',
    ts.robject({
      '@block/cycle': blockCycleInputSchema,
    }),
  ),
);
