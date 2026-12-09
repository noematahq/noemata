import { Table } from '@noemata/table/table.ts';
import {
  buildOptions,
  resolveTypes,
} from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/table_factory_expression_options.ts';
import type { FromArraysInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_arrays/from_arrays_schema.ts';
import { mapExpression } from '../../../../runtime/expressions/map_expression.ts';

/** `@expr/from_arrays`: a table built from one array per column. */
const FromArraysExpression = mapExpression((value: FromArraysInput) => {
  const expanded = isExpandedInput(value);
  return Table.fromArrays(
    expanded ? value.arrays : value,
    expanded ? { ...buildOptions(value), types: resolveTypes(value.types) } : undefined,
  );
});

function isExpandedInput(
  value: FromArraysInput,
): value is Extract<FromArraysInput, { arrays: unknown }> {
  return 'arrays' in value && !Array.isArray(value.arrays) && typeof value.arrays === 'object';
}

export default FromArraysExpression;
