import { ts } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../../schema_documents.ts';
import type { ArrowTypeSpec } from '../../../../../values/arrow_type_spec.ts';
import { arrowTypeSpecSchema } from '../../../../../values/arrow_type_spec.ts';
import {
  buildOptionProperties,
  type TableFactoryBuildOptions,
} from '../table_factory_expression_options.ts';
import { tableFactoryExpressionSchema } from '../table_factory_expression_schema.ts';

interface FromColumnInput extends TableFactoryBuildOptions {
  type: ArrowTypeSpec;
  values: unknown[];
}

export type FromColumnsInput = Record<string, FromColumnInput>;
export type ExprFromColumns = { '@expr/from_columns': Expressible<FromColumnsInput> };

const columnSchema = blocksDocument.def(
  'FromColumnInput',
  ts.object(
    { type: arrowTypeSpecSchema, values: ts.array(ts.any()), ...buildOptionProperties },
    { required: ['type', 'values'], additionalProperties: false },
  ),
);
const inputSchema = blocksDocument.def(
  'FromColumnsInput',
  ts.object({}, { additionalProperties: columnSchema, minProperties: 1 }),
);

export const exprFromColumnsSchema = tableFactoryExpressionSchema<
  '@expr/from_columns',
  FromColumnsInput
>('ExprFromColumns', '@expr/from_columns', inputSchema);
