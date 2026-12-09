import { Table } from '@noemata/table/table.ts';

/** Converts a bigint cell to a number. */
function argumentCell(value: unknown): unknown {
  return typeof value === 'bigint' ? Number(value) : value;
}

/**
 * Converts a table argument to an array of row objects with bigint cells as
 * numbers. Other argument values pass through unchanged.
 */
export function commandArgumentValue(value: unknown): unknown {
  if (!(value instanceof Table)) {
    return value;
  }
  return value
    .toRecords()
    .map((row) =>
      Object.fromEntries(Object.entries(row).map(([key, cell]) => [key, argumentCell(cell)])),
    );
}
