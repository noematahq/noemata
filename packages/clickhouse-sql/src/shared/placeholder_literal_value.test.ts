import { describe, expect, it } from 'vitest';
import { isNumberText } from '@noemata/sql/compile/literal_slots.ts';
import { numberTextValue } from '@noemata/sql/engine/parameter_reads.ts';
import { clickhouseLiteralValue } from './placeholder_literal_value.ts';

/** Values of a number placeholder, by name. */
const VALUES: Readonly<Record<string, unknown>> = {
  integer: 2,
  fraction: 0.5,
  negative: -3,
  negativeFraction: -2.5,
  zero: 0,
  negativeZero: -0,
  large: 5_000_000_000,
  wide: 2 ** 53 + 2,
  exponent: 1e21,
  smallExponent: 5e-7,
  bigint: 7n,
  wideBigint: 2n ** 64n + 1n,
  text: '2',
  fractionText: '2.0',
};

/** The literal of each of {@link VALUES} for a placeholder of `typeName`. */
function literals(typeName: string): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(VALUES).map(([name, value]) => [name, clickhouseLiteralValue(typeName, value)]),
  );
}

describe('clickhouseLiteralValue', () => {
  it('writes a number or a bigint of a float type as float text and number text as written', () => {
    expect(literals('Float64')).toEqual({
      integer: { number: '2.0' },
      fraction: { number: '0.5' },
      negative: { number: '-3.0' },
      negativeFraction: { number: '-2.5' },
      zero: { number: '0.0' },
      negativeZero: { number: '-0.0' },
      large: { number: '5000000000.0' },
      wide: { number: '9007199254740994.0' },
      exponent: { number: '1e+21' },
      smallExponent: { number: '5e-7' },
      bigint: { number: '7.0' },
      wideBigint: { number: '18446744073709551617.0' },
      text: { number: '2' },
      fractionText: { number: '2.0' },
    });
  });

  it('writes a number or a bigint of an integer type as integer text', () => {
    const { integer, negative, zero, negativeZero, large, bigint, wideBigint, text } =
      literals('UInt32');
    expect({ integer, negative, zero, negativeZero, large, bigint, wideBigint, text }).toEqual({
      integer: { number: '2' },
      negative: { number: '-3' },
      zero: { number: '0' },
      negativeZero: { number: '0' },
      large: { number: '5000000000' },
      bigint: { number: '7' },
      wideBigint: { number: '18446744073709551617' },
      text: { number: '2' },
    });
  });

  it('writes float text that the engine reads as the value', () => {
    const misread = Object.entries(VALUES).flatMap(([name, value]) => {
      const literal = clickhouseLiteralValue('Float64', value);
      const text = literal !== undefined && 'number' in literal ? literal.number : '';
      return isNumberText(text) && Object.is(numberTextValue(text), Number(value)) ? [] : [name];
    });
    expect(misread).toEqual([]);
  });

  it('refuses a number that is not finite', () => {
    expect([
      clickhouseLiteralValue('Float64', Number.POSITIVE_INFINITY),
      clickhouseLiteralValue('Float64', Number.NaN),
    ]).toEqual([undefined, undefined]);
  });
});
