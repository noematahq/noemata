import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { Column } from '@noemata/table/column.ts';
import { Table } from '@noemata/table/table.ts';
import { normalizeOperableExpressionInput } from '@noemata/frames-schema/blocks/nodes/expressions/operable_expression_input.ts';
import type {
  ExprDeriveFnInput,
  ExprDeriveFnInputProps,
} from '@noemata/frames-schema/blocks/nodes/expressions/_derive/_derive_schema.ts';
import { expectTable } from '../../../../values/lift.ts';
import { pipedExpression } from '../piped_expression.ts';

const EXPRESSION = '@expr/_derive';

/**
 * `@expr/_derive`: the source table with the declared columns
 * appended, each cell computed by one call of `row` per input row. The
 * callback runs once per row however many columns it declares, and every
 * column is built as its declared Arrow type, so a query after this step
 * reads typed columns rather than inferring them from the cells.
 */
const DeriveFnExpression = pipedExpression({
  read: (input: ExprDeriveFnInput) => {
    const { from, props } = normalizeOperableExpressionInput(input);
    return { from, props: validated(props) };
  },
  project: ({ columns, row }, value) => deriveRows(expectTable(value), columns, row),
});

function validated(props: ExprDeriveFnInputProps): ExprDeriveFnInputProps {
  if (typeof props.row !== 'function') {
    throw new TypeError(`${EXPRESSION}: \`row\` must be a function.`);
  }
  if (typeof props.columns !== 'object' || props.columns === null) {
    throw new TypeError(
      `${EXPRESSION}: \`columns\` must map each output column to its Arrow type.`,
    );
  }
  return props;
}

/**
 * Append the declared columns in one pass: `row` runs once per input row
 * and its values go straight into one array per column, each built as its
 * declared type. No intermediate record array, and the input is not
 * re-read per column as `Table.derive` would.
 */
function deriveRows(
  table: Table,
  columns: ExprDeriveFnInputProps['columns'],
  row: ExprDeriveFnInputProps['row'],
): Table {
  const names = Object.keys(columns);
  for (const name of names) {
    if (table.hasColumn(name)) {
      throw new Error(`${EXPRESSION}: column "${name}" already exists on the input.`);
    }
  }
  const cells = names.map(() => new Array<unknown>(table.numRows));
  let index = 0;
  for (const input of table) {
    const output = row(input, index);
    for (let at = 0; at < names.length; at += 1) {
      cells[at]![index] = output[names[at]!] ?? null;
    }
    index += 1;
  }
  const existing = table
    .fields()
    .map((field): [string, Column] => [field.name, table.getChild(field.name)]);
  const appended = names.map((name, at): [string, Column] => [
    name,
    new Column(columnFromArrayWithBigIntExtraction(cells[at]!, columns[name]!)),
  ]);
  return Table.fromColumns([...existing, ...appended], table.meta);
}

export default DeriveFnExpression;
