import type { ClickHouseExpression } from '@noemata/clickhouse-sql/ast.ts';
import { call, sql } from './rollup_sql.ts';

/** Stores signed Float64 significands in integer subtotals keyed by exponent. */
export function floatSumState(
  value: ClickHouseExpression,
  where: ClickHouseExpression | undefined,
): ClickHouseExpression {
  const { key, significand } = floatParts(value);
  const map = call('map', [key, significand]);
  return where === undefined
    ? call('sumMapSimpleState', [map])
    : call('sumMapSimpleStateIf', [map, where]);
}

/** Removes one input before converting the integer subtotals back to Float64. */
export function floatSumWithout(
  sum: ClickHouseExpression,
  excluded: ClickHouseExpression,
): ClickHouseExpression {
  const { key, significand } = floatParts(excluded);
  const remaining = sql`(__total - if(__exponent = ${key}, ${significand}, toInt128(0)))`;
  // Float64 uses a 1023 exponent bias and 52 fraction bits; subnormals use exponent 1.
  const decoded = sql`if(__exponent < 2047, toFloat64(${remaining}) * pow(2., toInt32(greatest(__exponent, 1)) - 1075), if(${remaining} = 0, 0., multiIf(__exponent = 2047, toFloat64('inf'), __exponent = 2048, -toFloat64('inf'), toFloat64('nan'))))`;
  return sql`arraySum(arrayMap((__exponent, __total) -> ${decoded}, mapKeys(${sum}), mapValues(${sum})))`;
}

/** Finite inputs use their IEEE 754 exponent; infinities and NaNs have count bins. */
function floatParts(value: ClickHouseExpression): {
  key: ClickHouseExpression;
  significand: ClickHouseExpression;
} {
  const bits = call('reinterpretAsUInt64', [value]);
  const exponent = sql`bitAnd(bitShiftRight(${bits}, 52), 2047)`;
  const fraction = sql`bitAnd(${bits}, 4503599627370495)`;
  const magnitude = sql`bitOr(${fraction}, if(${exponent} = 0, toUInt64(0), toUInt64(4503599627370496)))`;
  return {
    key: sql`toUInt16(if(${exponent} = 2047, if(isNaN(${value}), 2049, if(${value} > 0, 2047, 2048)), ${exponent}))`,
    // Int128 holds a 53-bit significand summed over up to UInt64's maximum row count.
    significand: sql`if(${exponent} = 2047, toInt128(1), if(bitTest(${bits}, 63), -toInt128(${magnitude}), toInt128(${magnitude})))`,
  };
}
