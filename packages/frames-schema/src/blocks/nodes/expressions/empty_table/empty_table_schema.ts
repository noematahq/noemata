import { ts } from '@noemata/tinyschema';
import type { ColumnTypeSpec } from '../../../../values/column_type_spec.ts';
import { COLUMN_TYPE_SPECS } from '../../../../values/column_type_spec.ts';
import { blocksDocument } from '../../../../schema_documents.ts';

/**
 * Input for `@expr/empty_table`: column name → {@link ColumnTypeSpec}. Emits a
 * zero-row `Table` whose columns carry those declared types.
 *
 * The typed spelling matters where a schema is needed over no rows — above all
 * as the `defaults` of a table-valued `@expr/workflow_state` read, whose value
 * binds as an external table in a join: the SQL references its columns, so the
 * empty default must still declare them. (`@expr/data_table` cannot express
 * this: it lifts any plain object *as data*, and an empty array infers no
 * columns.)
 *
 * @example
 * ```json
 * { "@expr/empty_table": { "ServiceName": "string", "value": "number" } }
 * ```
 */
export type ExprEmptyTableInput = Record<string, ColumnTypeSpec>;

export type ExprEmptyTable = {
  '@expr/empty_table': ExprEmptyTableInput;
};

export const exprEmptyTableSchema = ts.exact<ExprEmptyTable>()(
  blocksDocument.def(
    'ExprEmptyTable',
    ts.robject({
      '@expr/empty_table': blocksDocument.def(
        'ExprEmptyTableInput',
        ts.object(
          {},
          {
            additionalProperties: ts.string([...COLUMN_TYPE_SPECS]),
          },
        ),
      ),
    }),
  ),
);
