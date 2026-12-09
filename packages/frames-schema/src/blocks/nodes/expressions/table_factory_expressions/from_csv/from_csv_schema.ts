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

interface FromCSVColumn {
  name?: string;
  type?: ArrowTypeSpec;
}

export type FromCSVInput =
  string | ({ file: string; columns?: FromCSVColumn[] } & TableFactoryBuildOptions);
export type ExprFromCSV = { '@expr/from_csv': Expressible<FromCSVInput> };

const inputSchema = blocksDocument.def(
  'FromCSVInput',
  ts.oneOf([
    ts.string(),
    ts.object(
      {
        file: ts.string({ minLength: 1 }),
        columns: ts.array(
          ts.object(
            { name: ts.string({ minLength: 1 }), type: arrowTypeSpecSchema },
            { additionalProperties: false },
          ),
        ),
        ...buildOptionProperties,
      },
      { required: ['file'], additionalProperties: false },
    ),
  ]),
);

export const exprFromCSVSchema = tableFactoryExpressionSchema<'@expr/from_csv', FromCSVInput>(
  'ExprFromCSV',
  '@expr/from_csv',
  inputSchema,
);
