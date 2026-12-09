import type { TableFunctionTableArgument } from '@noemata/sql/table_function_table.ts';
import {
  NONDETERMINISTIC_FUNCTIONS as REPORTED_NONDETERMINISTIC,
  SCALAR_FUNCTIONS,
} from '../../artifacts/catalog.ts';

/**
 * Classification of the functions that are not aggregates, from the
 * generated catalog. `aggregate_functions.ts` classifies aggregates.
 *
 * @module
 */

const SCALARS = new Set(SCALAR_FUNCTIONS);
const SCALARS_LOWER = new Set(SCALAR_FUNCTIONS.map((name) => name.toLowerCase()));

/** Whether a function can read a table or set through an identifier argument. */
export function hasRelationArguments(name: string): boolean {
  return /^(global)?(not)?(null)?in(ignoreset)?$/i.test(name);
}

/**
 * `cluster` and `clusterAllReplicas` read the table named by their second
 * argument: `db.table`, `db, table` over two arguments, or a nested table
 * function call.
 */
const CLUSTER_TABLE: TableFunctionTableArgument = { position: 1, split: true };

/** The argument that names the table a table function reads; see `QueryCatalogs.tableFunctionTable`. */
export function tableFunctionTable(name: string): TableFunctionTableArgument | undefined {
  return name === 'cluster' || name === 'clusterAllReplicas' ? CLUSTER_TABLE : undefined;
}

/**
 * Functions the pinned ClickHouse marks deterministic that can return different
 * values for the same row. `hasThreadFuzzer` depends on the build.
 */
const FLAGGED_DETERMINISTIC = ['hasThreadFuzzer'];

/**
 * Non-aggregate functions that may return different values for the same row:
 * the functions the pinned ClickHouse reports with `deterministic` set to 0 or
 * unknown, and {@link FLAGGED_DETERMINISTIC}.
 */
export const NONDETERMINISTIC_FUNCTIONS: readonly string[] = [
  ...REPORTED_NONDETERMINISTIC,
  ...FLAGGED_DETERMINISTIC,
];

const NONDETERMINISTIC_LOWER = new Set(
  NONDETERMINISTIC_FUNCTIONS.map((name) => name.toLowerCase()),
);

/**
 * Returns whether `name` matches a function in
 * {@link NONDETERMINISTIC_FUNCTIONS}, ignoring case.
 */
export function isNondeterministicFunction(name: string): boolean {
  return NONDETERMINISTIC_LOWER.has(name.toLowerCase());
}

/** Returns whether ClickHouse ships the scalar function `name`. */
export function isScalarFunction(name: string): boolean {
  return SCALARS.has(name) || SCALARS_LOWER.has(name.toLowerCase());
}
