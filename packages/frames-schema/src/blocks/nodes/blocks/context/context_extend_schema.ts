import { ts } from '@noemata/tinyschema';
import type { Primitive } from '@noemata/std-types/primitive.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expression } from '../../expressions/index.ts';
import { expressionSchema } from '../../expressions/index.ts';

/**
 * Bindings a context publishes to its descendants — shared by `@block/context`
 * and `@expr/context`.
 *
 * It lives in its own leaf module because those two sit on opposite sides of
 * the block/expression split: were it declared alongside `@block/context`'s
 * props, `@expr/context` would pull the whole block graph in while the
 * expression graph is still initialising, and whichever schema module the
 * bundle happens to enter first would decide whether the `Expressible*` slots
 * are already bound (see `expressible.ts`).
 */
export type ContextExtend = Record<string, Expression | Primitive | Primitive[]>;

const primitiveSchema = ts.oneOf([ts.number(), ts.string(), ts.boolean()]);

export const contextExtendSchema = ts.exact<ContextExtend>()(
  blocksDocument.def(
    'ContextExtend',
    ts.object(
      {},
      {
        additionalProperties: ts.oneOf([
          ts.lazy(() => expressionSchema),
          primitiveSchema,
          ts.array(primitiveSchema),
        ]),
      },
    ),
  ),
);
