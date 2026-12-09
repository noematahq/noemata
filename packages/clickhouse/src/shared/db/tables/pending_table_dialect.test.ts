import { describe, expect, it } from 'vitest';
import { clickhousePendingTables } from './pending_table_dialect.ts';

describe('clickhousePendingTables', () => {
  it('reads a created table as the `null` table function with the declared structure', () => {
    expect(
      clickhousePendingTables.emptyTable(
        new Map([
          ['t', "DateTime64(9, 'UTC')"],
          ['service name', 'LowCardinality(String)'],
          ['attrs', 'Map(String, String)'],
        ]),
      ),
    ).toEqual({
      table_function: {
        name: 'null',
        arguments: [
          "'`t` DateTime64(9, \\'UTC\\'), `service name` LowCardinality(String), `attrs` Map(String, String)'",
        ],
      },
    });
  });

  it('reads an added column as its default in the type of the column, or as the default of the type', () => {
    expect({
      declared: clickhousePendingTables.addedColumn({
        type: 'LowCardinality(String)',
        default: "'eu'",
      }),
      expression: clickhousePendingTables.addedColumn({ type: 'Date', default: 'toDate(t)' }),
      none: clickhousePendingTables.addedColumn({ type: "DateTime('UTC')", default: null }),
    }).toEqual({
      declared: "CAST('eu', 'LowCardinality(String)')",
      expression: "CAST(toDate(t), 'Date')",
      none: "defaultValueOfTypeName('DateTime(\\'UTC\\')')",
    });
  });
});
