import mapValues from 'lodash-es/mapValues.js';
import { toArrowDataType } from '@noemata/frames-schema/values/arrow_type_spec.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { buildOptions } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/table_factory_expression_options.ts';
import type { FromColumnsInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_columns/from_columns_schema.ts';
import { mapExpression } from '../../../../runtime/expressions/map_expression.ts';

/** `@expr/from_columns`: a table built from typed column definitions. */
const FromColumnsExpression = mapExpression((value: FromColumnsInput) =>
  Table.fromColumns(
    Object.entries(
      mapValues(value, (column) =>
        Column.fromArray(
          column.values,
          toArrowDataType(column.type),
          undefined,
          buildOptions(column),
        ),
      ),
    ),
  ),
);

export default FromColumnsExpression;
