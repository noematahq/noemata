import { tableFromIPC } from '@uwdata/flechette';
import { map } from 'rxjs';
import { ARROW_READ_OPTIONS } from '@noemata/table/arrow_read_options.ts';
import { Table } from '@noemata/table/table.ts';
import type { FromArrowInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_arrow/from_arrow_schema.ts';
import { readTableFactoryFile, tableFactoryFileExpression } from '../read_table_factory_file.ts';
import { TableFactoryExpressionFileError } from '../table_factory_expression_errors.ts';

/** `@expr/from_arrow`: the table an Arrow IPC file in the workspace holds. */
const FromArrowExpression = tableFactoryFileExpression((source, value: FromArrowInput) => {
  const file = typeof value === 'string' ? value : value.file;
  return readTableFactoryFile(source, '@expr/from_arrow', file).pipe(
    map((contents) => {
      if (!('binary' in contents)) {
        throw new TableFactoryExpressionFileError(
          '@expr/from_arrow',
          `file "${file}" is text; Arrow input must use a binary extension`,
        );
      }
      return Table.fromArrow(tableFromIPC(contents.binary, ARROW_READ_OPTIONS));
    }),
  );
});

export default FromArrowExpression;
