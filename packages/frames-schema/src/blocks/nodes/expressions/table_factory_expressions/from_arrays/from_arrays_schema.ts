import { ts } from '@noemata/tinyschema';
import type { Expressible } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../../schema_documents.ts';
import { arrowTypeSpecSchema } from '../../../../../values/arrow_type_spec.ts';
import {
  buildOptionProperties,
  type ArrowTypeMap,
  type TableFactoryBuildOptions,
} from '../table_factory_expression_options.ts';
import { tableFactoryExpressionSchema } from '../table_factory_expression_schema.ts';

type TableArrays = Record<string, unknown[]>;
export type FromArraysInput =
  TableArrays | ({ arrays: TableArrays; types?: ArrowTypeMap } & TableFactoryBuildOptions);
export type ExprFromArrays = { '@expr/from_arrays': Expressible<FromArraysInput> };

const arraysSchema = ts.object({}, { additionalProperties: ts.array(ts.any()) });
const inputSchema = blocksDocument.def(
  'FromArraysInput',
  ts.oneOf([
    arraysSchema,
    ts.object(
      {
        arrays: arraysSchema,
        types: ts.object({}, { additionalProperties: arrowTypeSpecSchema }),
        ...buildOptionProperties,
      },
      { required: ['arrays'], additionalProperties: false },
    ),
  ]),
);

export const exprFromArraysSchema = tableFactoryExpressionSchema<
  '@expr/from_arrays',
  FromArraysInput
>('ExprFromArrays', '@expr/from_arrays', inputSchema);
