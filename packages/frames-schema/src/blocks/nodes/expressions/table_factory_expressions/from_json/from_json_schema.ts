import { ts } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../../schema_documents.ts';
import { tableFactoryExpressionSchema } from '../table_factory_expression_schema.ts';

/** A path string, or `{ file, column? }` — `column` names the one output column (`value` by default). */
export type FromJSONInput = string | { file: string; column?: string };
export type ExprFromJSON = { '@expr/from_json': Expressible<FromJSONInput> };

export const FROM_JSON_DEFAULT_COLUMN = 'value';

const inputSchema = blocksDocument.def(
  'FromJSONInput',
  ts.oneOf([
    ts.string(),
    ts.object(
      { file: ts.string({ minLength: 1 }), column: ts.string({ minLength: 1 }) },
      { required: ['file'], additionalProperties: false },
    ),
  ]),
);

export const exprFromJSONSchema = tableFactoryExpressionSchema<'@expr/from_json', FromJSONInput>(
  'ExprFromJSON',
  '@expr/from_json',
  inputSchema,
);
