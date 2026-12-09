import type { Table } from '@noemata/table/table.ts';

/**
 * The result type of each format a command returns. `json` holds the type of
 * the JSON result. `arrow`, when present, is a {@link Table}. A command that
 * returns no rows returns an empty table with its column types.
 */
export interface CommandResults {
  json?: unknown;
  arrow?: Table;
}

/** A format a command can return its result in: a JSON value, or an Arrow table. */
export type CommandFormat = keyof CommandResults;

/** The result types of a command whose JSON result is `J` and that returns an Arrow table when `A` is `true`. */
export type CommandResultsOf<J, A extends boolean> = ([J] extends [never] ? {} : { json: J }) &
  (A extends true ? { arrow: Table } : {});
