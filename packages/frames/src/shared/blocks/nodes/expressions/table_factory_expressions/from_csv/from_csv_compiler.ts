import { autoType, csvParse } from 'd3-dsv';
import { catchError, map, throwError } from 'rxjs';
import { toArrowDataType } from '@noemata/frames-schema/values/arrow_type_spec.ts';
import { Table } from '@noemata/table/table.ts';
import { parseArrowTextValue } from '@noemata/table/parse_arrow_text_value.ts';
import { buildOptions } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/table_factory_expression_options.ts';
import type { FromCSVInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_csv/from_csv_schema.ts';
import { readTableFactoryText, tableFactoryFileExpression } from '../read_table_factory_file.ts';
import {
  TableFactoryExpressionFileError,
  TableFactoryExpressionInputError,
} from '../table_factory_expression_errors.ts';

/** `@expr/from_csv`: the table a CSV file in the workspace holds. */
const FromCSVExpression = tableFactoryFileExpression((source, value: FromCSVInput) => {
  const file = typeof value === 'string' ? value : value.file;
  return readTableFactoryText(source, '@expr/from_csv', file).pipe(
    map((text) => {
      const rows = csvParse(text);
      const columns = typeof value === 'string' ? [] : (value.columns ?? []);
      if (columns.length > rows.columns.length) {
        throw new TableFactoryExpressionInputError(
          '@expr/from_csv',
          `declares ${columns.length} columns but the file has ${rows.columns.length}`,
        );
      }
      const outputNames = rows.columns.map(
        (sourceName, index) => columns[index]?.name ?? sourceName,
      );
      const seenNames = new Set<string>();
      const duplicateName = outputNames.find((name) => {
        if (seenNames.has(name)) {
          return true;
        }
        seenNames.add(name);
        return false;
      });
      if (duplicateName !== undefined) {
        throw new TableFactoryExpressionInputError(
          '@expr/from_csv',
          `output column name "${duplicateName}" is duplicated`,
        );
      }
      const parsedColumns = rows.columns.map((sourceName, index) => {
        const column = columns[index];
        const outputName = outputNames[index];
        const type = column?.type ? toArrowDataType(column.type) : undefined;
        const values = rows.map((row) => row[sourceName] ?? '');
        return {
          outputName,
          type,
          values: type
            ? values.map((cell) => parseArrowTextValue(cell, type))
            : values.map(inferCSVValue),
        };
      });
      const arrays = Object.fromEntries(
        parsedColumns.map(({ outputName, values }) => [outputName, values]),
      );
      const types = Object.fromEntries(
        parsedColumns.flatMap(({ outputName, type }) =>
          type ? [[outputName, type] as const] : [],
        ),
      );
      return Table.fromArrays(arrays, {
        ...(typeof value === 'string' ? {} : buildOptions(value)),
        types,
      });
    }),
    catchError((cause) =>
      TableFactoryExpressionFileError.is(cause) || TableFactoryExpressionInputError.is(cause)
        ? throwError(() => cause)
        : throwError(
            () =>
              new TableFactoryExpressionInputError(
                '@expr/from_csv',
                `cannot parse file "${file}"`,
                { cause },
              ),
          ),
    ),
  );
});

function inferCSVValue(value: string): unknown {
  return autoType<Record<'value', unknown>, 'value'>({ value }).value;
}

export default FromCSVExpression;
