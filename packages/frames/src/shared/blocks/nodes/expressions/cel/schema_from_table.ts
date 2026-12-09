import type { Table } from '@noemata/table/table.ts';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';
import type { CELContextVar, CELSchema } from './schema.ts';
import { DYN, inferTypeFromValue, type CELType } from './types.ts';

/**
 * Build a {@link CELSchema} from a Table's Arrow schema plus optional
 * context variables. Context vars take a concrete Arrow type — the
 * caller may supply one explicitly per-name, otherwise it's inferred
 * from the JS value via {@link inferTypeFromValue}.
 *
 * Columns are typed by their *logical* type: a codec column (e.g.
 * `json`) reads as decoded values, so it is typed {@link DYN}, not its
 * physical Arrow type. CEL already binds the decoded value at runtime
 * (`Column.raw`); this aligns the static type with it.
 *
 * Columns and context vars may collide; column entries are listed in
 * `columns` and context-var entries in `contextVars`. The runtime
 * row evaluator handles the shadowing: column cells are written into
 * the per-row ctx *after* context values, so columns win.
 */
export function celSchemaFromTable(
  table: Table,
  contextValues?: Readonly<Record<string, CELContextVar>>,
): CELSchema {
  const columns: Record<string, CELType> = {};
  for (const field of table.fields()) {
    // A codec transforms physical → logical, so the physical Arrow type
    // is not the value CEL sees. `json` decodes to an object/array/
    // primitive — dynamic. An opaque codec (`table`) is typed DYN too,
    // but referencing such a column is refused at evaluation
    // (`collectInputs`) — its Table cells aren't CEL-representable.
    // A dictionary is an encoding, not a logical type — cells read as
    // their value type — so CEL types the column by what it decodes to.
    // Otherwise a low-cardinality string column stops unifying with a
    // string literal and every expression over it falls back to
    // row-by-row inference.
    columns[field.name] = table.columnMeta[field.name]?.codec
      ? DYN
      : dictionaryValueType(field.type);
  }
  const contextVars: Record<string, CELType> = {};
  if (contextValues) {
    for (const [name, entry] of Object.entries(contextValues)) {
      contextVars[name] = entry.type ?? inferTypeFromValue(entry.value);
    }
  }
  return { columns, contextVars };
}

/**
 * Extract the bare `value` map from a `contextValues` shape, suitable
 * for passing to a compiled CEL evaluator's `evaluate(..., ctx)`.
 */
export function contextValueMap(
  contextValues?: Readonly<Record<string, CELContextVar>>,
): Record<string, unknown> | undefined {
  if (!contextValues) return undefined;
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(contextValues)) {
    out[name] = entry.value;
  }
  return out;
}
