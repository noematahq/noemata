import { Table as ArrowTable, Type } from '@uwdata/flechette';
import type { Batch, Column as ArrowColumn, DataType, Field } from '@uwdata/flechette';
import { columnFromArrayWithBigIntExtraction } from '@noemata/table/big_int_extraction.ts';
import { writeArrowIPCStream } from './arrow_ipc_stream.ts';

/**
 * Encode an Arrow table into an owned IPC stream buffer, without wrapper metadata.
 *
 * Flechette writes a dictionary column with the dictionary of its first batch,
 * and numbers dictionaries by their value-type object. ClickHouse sends a new
 * dictionary with each block whose values differ, and rebuilding two columns
 * from one field type gives two dictionaries the same value type. A table in
 * either state is written with its multi-batch and dictionary columns rebuilt
 * into one batch, each dictionary under its own value type; the fields keep
 * their names and nullability.
 */
export function encodeArrowIPC(table: ArrowTable): Uint8Array<ArrayBuffer> {
  return writeArrowIPCStream(writesAsIs(table) ? table : rebuilt(table));
}

/** Whether flechette's writer reproduces `table` as it is. */
function writesAsIs(table: ArrowTable): boolean {
  const owners = new Map<DataType, ArrowColumn<unknown>>();
  return table.children.every((column) => {
    const [first] = column.data;
    return (
      first === undefined ||
      (column.data.every((batch) => sameDictionaries(first, batch)) &&
        ownsValueTypes(first, owners))
    );
  });
}

/** Whether `other`, nested batches included, uses the dictionaries of `first`. */
function sameDictionaries(first: Batch<unknown>, other: Batch<unknown>): boolean {
  if (first.type.typeId === Type.Dictionary && dictionaryOf(first) !== dictionaryOf(other)) {
    return false;
  }
  return first.children?.every((child, i) => sameDictionaries(child, other.children![i]!)) ?? true;
}

/** Whether no dictionary of `batch` shares its value type with a different dictionary in `owners`. */
function ownsValueTypes(
  batch: Batch<unknown>,
  owners: Map<DataType, ArrowColumn<unknown>>,
): boolean {
  if (batch.type.typeId === Type.Dictionary) {
    const dictionary = dictionaryOf(batch);
    const owner = owners.get(dictionary.type);
    if (owner !== undefined && owner !== dictionary) {
      return false;
    }
    owners.set(dictionary.type, dictionary);
    const [values] = dictionary.data;
    if (values !== undefined && !ownsValueTypes(values, owners)) {
      return false;
    }
  }
  return batch.children?.every((child) => ownsValueTypes(child, owners)) ?? true;
}

function dictionaryOf(batch: Batch<unknown>): ArrowColumn<unknown> {
  return (batch as Batch<unknown> & { dictionary: ArrowColumn<unknown> }).dictionary;
}

/**
 * `table` with each multi-batch or dictionary column rebuilt from its values
 * into one batch, each dictionary under a value type of its own.
 */
function rebuilt(table: ArrowTable): ArrowTable {
  const children = table.children.map((column) =>
    column.data.length === 1 && !hasDictionary(column.type)
      ? column
      : columnFromArrayWithBigIntExtraction(Array.from(column), ownDictionaryTypes(column.type)),
  );
  const fields = table.schema.fields.map((field, i) => ({ ...field, type: children[i]!.type }));
  return new ArrowTable({ ...table.schema, fields }, children);
}

function hasDictionary(type: DataType): boolean {
  return type.typeId === Type.Dictionary || childFields(type).some((f) => hasDictionary(f.type));
}

/** `type` with a new value-type object for each dictionary in it. */
function ownDictionaryTypes<T extends DataType>(type: T): T {
  if (type.typeId === Type.Dictionary) {
    return { ...type, dictionary: ownDictionaryTypes({ ...type.dictionary }) };
  }
  const children = childFields(type);
  return children.length === 0
    ? type
    : { ...type, children: children.map((f) => ({ ...f, type: ownDictionaryTypes(f.type) })) };
}

function childFields(type: DataType): readonly Field[] {
  return (type as DataType & { readonly children?: readonly Field[] }).children ?? [];
}
