import type { QueryIntervalUnit, QueryLogicalType } from '@noemata/sql/query_node.ts';

/** ClickHouse's type name for each IR logical type. */
export const CLICKHOUSE_TYPE_NAMES: Readonly<Record<QueryLogicalType, string>> = {
  string: 'String',
  bool: 'Bool',
  int32: 'Int32',
  int64: 'Int64',
  uint32: 'UInt32',
  uint64: 'UInt64',
  float64: 'Float64',
  date: 'Date',
  datetime: 'DateTime',
  datetime64: 'DateTime64(3)',
  json: 'JSON',
};

/** ClickHouse type names with an IR logical type. */
const LOGICAL_TYPES: Readonly<Record<string, QueryLogicalType>> = {
  string: 'string',
  bool: 'bool',
  boolean: 'bool',
  int32: 'int32',
  int64: 'int64',
  uint32: 'uint32',
  uint64: 'uint64',
  float64: 'float64',
  date: 'date',
  datetime: 'datetime',
  datetime64: 'datetime64',
  json: 'json',
};

/** The logical type of a ClickHouse type text, ignoring spaces, case, and type arguments. */
export function logicalType(type: string): QueryLogicalType | undefined {
  return LOGICAL_TYPES[type.replace(/\s+/g, '').replace(/\(.*$/, '').toLowerCase()];
}

/**
 * The logical type that a `CAST` to the type text `type` casts to, or
 * `undefined` for a type without one. Only `DateTime64` keeps a logical type
 * with type arguments.
 */
export function castLogicalType(type: string): QueryLogicalType | undefined {
  const logical = logicalType(type);
  return logical === undefined || (type.includes('(') && logical !== 'datetime64')
    ? undefined
    : logical;
}

/** The interval unit of each `INTERVAL` unit keyword, in upper case. */
export const CLICKHOUSE_INTERVAL_UNITS: Readonly<Record<string, QueryIntervalUnit>> = {
  YEAR: 'year',
  YEARS: 'year',
  MONTH: 'month',
  MONTHS: 'month',
  WEEK: 'week',
  WEEKS: 'week',
  DAY: 'day',
  DAYS: 'day',
  HOUR: 'hour',
  HOURS: 'hour',
  MINUTE: 'minute',
  MINUTES: 'minute',
  SECOND: 'second',
  SECONDS: 'second',
  MILLISECOND: 'millisecond',
  MILLISECONDS: 'millisecond',
};
