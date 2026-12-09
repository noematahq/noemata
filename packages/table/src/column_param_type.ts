import { type DataType, Type } from '@uwdata/flechette';
import type { QueryParamType } from '@noemata/sql/query_node.ts';
import { dictionaryValueType } from '@noemata/table/value_codec.ts';

/**
 * Map a column's Arrow ({@link DataType}) to the {@link QueryParamType} its
 * decoded values bind as — so a `<column> = <value>` filter built from a cell or
 * legend value compares like-for-like instead of stringifying everything (which
 * would make `numeric_col = {p:String}` a ClickHouse type error).
 *
 * Returns `undefined` for types whose equality binding is fragile or
 * meaningless — temporal (filter time via the timerange, not cell equality),
 * decimal (needs precision/scale), and any composite/other type — so the caller
 * omits the filter action rather than emit a predicate that fails at query time.
 * A `Dictionary` column (ClickHouse `LowCardinality`) is unwrapped to its value
 * type; its decoded values are already the underlying scalars.
 */
export function columnParamType(type: DataType): QueryParamType | undefined {
  const resolved = dictionaryValueType(type);

  switch (resolved.typeId) {
    case Type.Utf8:
    case Type.LargeUtf8:
    case Type.Utf8View:
      return 'string';
    case Type.Bool:
      return 'bool';
    case Type.Int: {
      const int = resolved as { bitWidth?: number; signed?: boolean };
      const signed = int.signed !== false;
      const wide = (int.bitWidth ?? 64) >= 64;
      if (wide) {
        return signed ? 'int64' : 'uint64';
      }
      return signed ? 'int32' : 'uint32';
    }
    case Type.Float:
      return 'float64';
    default:
      return undefined;
  }
}
