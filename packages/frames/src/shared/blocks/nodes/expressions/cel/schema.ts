import type { DataType } from '@uwdata/flechette';
import type { CELType } from './types.ts';

/**
 * Per-evaluation typing context for a CEL expression. Used by the
 * validator (to decide which identifiers are known) and the output-
 * type resolver (to pick a concrete Arrow type for column build).
 *
 * Types are {@link CELType}: a concrete Arrow type or `DYN`. A
 * `json`-codec column is typed by its *logical* type (`DYN`), not its
 * physical `Utf8` — see {@link celSchemaFromTable}.
 */
export interface CELSchema {
  /** Column name → logical CEL type. */
  readonly columns: Readonly<Record<string, CELType>>;
  /** Context-variable name → logical CEL type. */
  readonly contextVars?: Readonly<Record<string, CELType>>;
}

/**
 * Caller-facing context-variable entry. `value` is the runtime JS
 * value; `type` is the Arrow type recorded on the schema. When
 * `type` is omitted, {@link celSchemaFromTable} infers it from the
 * value.
 */
export interface CELContextVar {
  readonly value: unknown;
  readonly type?: DataType;
}
