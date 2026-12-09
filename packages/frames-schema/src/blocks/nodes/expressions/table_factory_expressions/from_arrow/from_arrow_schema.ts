import { ts } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../../schema_documents.ts';
import { tableFactoryExpressionSchema } from '../table_factory_expression_schema.ts';

export type FromArrowInput = string | { file: string };
export type ExprFromArrow = { '@expr/from_arrow': Expressible<FromArrowInput> };

const inputSchema = blocksDocument.def(
  'FromArrowInput',
  ts.oneOf([
    ts.string(),
    ts.object(
      { file: ts.string({ minLength: 1 }) },
      { required: ['file'], additionalProperties: false },
    ),
  ]),
);

export const exprFromArrowSchema = tableFactoryExpressionSchema<'@expr/from_arrow', FromArrowInput>(
  'ExprFromArrow',
  '@expr/from_arrow',
  inputSchema,
);
