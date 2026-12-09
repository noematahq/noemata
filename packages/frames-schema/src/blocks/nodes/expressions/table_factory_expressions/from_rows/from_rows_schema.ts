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

type TableRows = Record<string, unknown>[];
export type FromRowsInput =
  TableRows | ({ rows: TableRows; types?: ArrowTypeMap } & TableFactoryBuildOptions);
export type ExprFromRows = { '@expr/from_rows': Expressible<FromRowsInput> };

const rowsSchema = ts.array(ts.object({}, { additionalProperties: ts.any() }));
const inputSchema = blocksDocument.def(
  'FromRowsInput',
  ts.oneOf([
    rowsSchema,
    ts.object(
      {
        rows: rowsSchema,
        types: ts.object({}, { additionalProperties: arrowTypeSpecSchema }),
        ...buildOptionProperties,
      },
      { required: ['rows'], additionalProperties: false },
    ),
  ]),
);

export const exprFromRowsSchema = tableFactoryExpressionSchema<'@expr/from_rows', FromRowsInput>(
  'ExprFromRows',
  '@expr/from_rows',
  inputSchema,
);
