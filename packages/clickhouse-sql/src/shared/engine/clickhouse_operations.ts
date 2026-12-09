import { COALESCE, isNullOperation } from '@noemata/sql/plan/in_memory_operations.ts';
import type { InMemoryOp } from '@noemata/sql/plan/in_memory_type_rules.ts';
import { clickHouseJSONOperation } from '../in_memory_json.ts';

/** The operations of the calls, casts and macros the in-memory planner recognizes. */
export const CLICKHOUSE_OP = {
  cast_float64: { cast: { target: 'float64' } },
  cast_int64: { cast: { target: 'int64' } },
  cast_string: { cast: { target: 'string' } },
  to_int64: { to_int64: {} },
  to_float64: { to_float64: {} },
  to_string: { to_string: {} },
  abs: { abs: {} },
  add: { arithmetic: { operator: 'add' } },
  subtract: { arithmetic: { operator: 'subtract' } },
  multiply: { arithmetic: { operator: 'multiply' } },
  divide: { arithmetic: { operator: 'divide' } },
  modulo: { arithmetic: { operator: 'modulo' } },
  concat: { concat: {} },
  replace_all: { replace_all: {} },
  starts_with: { starts_with: {} },
  greatest: { greatest: {} },
  least: { least: {} },
  list: { list: {} },
  list_concat: { list_concat: {} },
  list_slice: { list_slice: {} },
  list_has: { list_has: {} },
  map: { map: {} },
  map_from_arrays: { map_from_arrays: {} },
  subscript: { subscript: {} },
  to_datetime64: { to_datetime64: {} },
  epoch_millis: { epoch_millis: {} },
  from_epoch_millis: { from_epoch_millis: {} },
  iso_timestamp: { iso_timestamp: {} },
  sha256_hex: { sha256_hex: {} },
  encode_route_segment: { encode_route_segment: {} },
} as const satisfies Record<string, InMemoryOp>;

/**
 * The operation of a call to the function `name` with `count` arguments, or
 * `undefined` for a call the planner reads otherwise or not at all.
 */
export function functionOperation(name: string, count: number): InMemoryOp | undefined {
  switch (name) {
    // Other precisions change rounding or the representable range of subsequent arithmetic.
    case 'toDateTime64':
      return count === 2 || count === 3 ? CLICKHOUSE_OP.to_datetime64 : undefined;
    case 'toUnixTimestamp64Milli':
      return count === 1 ? CLICKHOUSE_OP.epoch_millis : undefined;
    // Epoch conversion preserves the instant and the timezone used by calendar arithmetic.
    case 'fromUnixTimestamp64Milli':
      return count === 1 || count === 2 ? CLICKHOUSE_OP.from_epoch_millis : undefined;
    case 'toFloat64':
      return count === 1 ? CLICKHOUSE_OP.to_float64 : undefined;
    case 'toInt64':
      return count === 1 ? CLICKHOUSE_OP.to_int64 : undefined;
    case 'array':
      return CLICKHOUSE_OP.list;
    case 'arrayConcat':
      return count >= 1 ? CLICKHOUSE_OP.list_concat : undefined;
    case 'arraySlice':
      return count === 2 ? CLICKHOUSE_OP.list_slice : undefined;
    // `has` also reads a map or a JSON value, which the type rules leave remote.
    case 'has':
      return count === 2 ? CLICKHOUSE_OP.list_has : undefined;
    // An odd argument count is an error in ClickHouse, and no arguments make a
    // `Map(Nothing, Nothing)`.
    case 'map':
      return count >= 2 && count % 2 === 0 ? CLICKHOUSE_OP.map : undefined;
    case 'mapFromArrays':
      return count === 2 ? CLICKHOUSE_OP.map_from_arrays : undefined;
    // `toString(x)` as a built call, never reduced to a cast: the
    // `Nullable(String)` of a nullable operand.
    case 'toString':
      return count === 1 ? CLICKHOUSE_OP.to_string : undefined;
    case 'abs':
      return count === 1 ? CLICKHOUSE_OP.abs : undefined;
    // `%` parses as the `modulo` call; `divide(a, b)` is the function form of `/`.
    case 'divide':
      return count === 2 ? CLICKHOUSE_OP.divide : undefined;
    case 'modulo':
      return count === 2 ? CLICKHOUSE_OP.modulo : undefined;
    case 'isNotNull':
      return count === 1 ? isNullOperation(true) : undefined;
    case 'greatest':
      return count >= 2 ? CLICKHOUSE_OP.greatest : undefined;
    case 'least':
      return count >= 2 ? CLICKHOUSE_OP.least : undefined;
    case 'replaceAll':
      return count === 3 ? CLICKHOUSE_OP.replace_all : undefined;
    case 'startsWith':
      return count === 2 ? CLICKHOUSE_OP.starts_with : undefined;
    case 'concat':
      return count >= 1 ? CLICKHOUSE_OP.concat : undefined;
  }
  const lower = name.toLowerCase();
  if (lower === 'coalesce') {
    return COALESCE;
  }
  if (lower === 'isnull') {
    return count === 1 ? isNullOperation(false) : undefined;
  }
  return clickHouseJSONOperation(name);
}
