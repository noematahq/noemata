import { utf8 } from '@uwdata/flechette';
import { map } from 'rxjs';
import { Table } from '@noemata/table/table.ts';
import {
  FROM_JSON_DEFAULT_COLUMN,
  type FromJSONInput,
} from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_json/from_json_schema.ts';
import { readTableFactoryText, tableFactoryFileExpression } from '../read_table_factory_file.ts';
import { TableFactoryExpressionInputError } from '../table_factory_expression_errors.ts';

/**
 * Read one JSON file from the workspace as a one-row, one-column table whose
 * cell carries the `json` codec, so the document reads as a value wherever a
 * table flows (a `@block/kv`, a drawer, an `@expr/get`). The whole document
 * is the cell: an array is one cell holding an array, not one row per element.
 */
const FromJSONExpression = tableFactoryFileExpression((source, value: FromJSONInput) => {
  const { file, column = FROM_JSON_DEFAULT_COLUMN } =
    typeof value === 'string' ? { file: value } : value;
  return readTableFactoryText(source, '@expr/from_json', file).pipe(
    map((text) => {
      let document: unknown;
      try {
        document = JSON.parse(text);
      } catch (cause) {
        throw new TableFactoryExpressionInputError(
          '@expr/from_json',
          `cannot parse file "${file}" as JSON`,
          { cause },
        );
      }
      return Table.fromArrays(
        { [column]: [document] },
        { types: { [column]: utf8() }, columnMeta: { [column]: { codec: 'json' } } },
      );
    }),
  );
});

export default FromJSONExpression;
