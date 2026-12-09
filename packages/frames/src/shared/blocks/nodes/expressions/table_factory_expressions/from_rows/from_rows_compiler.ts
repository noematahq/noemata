import { Table } from '@noemata/table/table.ts';
import {
  buildOptions,
  resolveTypes,
} from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/table_factory_expression_options.ts';
import type { FromRowsInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_rows/from_rows_schema.ts';
import { mapExpression } from '../../../../runtime/expressions/map_expression.ts';

/** `@expr/from_rows`: a table built from one object per row. */
const FromRowsExpression = mapExpression((value: FromRowsInput) => {
  const expanded = !Array.isArray(value);
  return Table.fromDocuments(
    expanded ? value.rows : value,
    expanded ? { ...buildOptions(value), types: resolveTypes(value.types) } : undefined,
  );
});

export default FromRowsExpression;
