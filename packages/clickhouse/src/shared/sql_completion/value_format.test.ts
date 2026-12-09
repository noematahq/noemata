import { describe, expect, it } from 'vitest';
import {
  escapeSingleQuotedLiteral,
  formatValueLiteral,
  isComplexValueType,
  isUnquotedLiteralType,
} from './value_format.ts';

describe('isUnquotedLiteralType', () => {
  it.each([
    ['UInt8', true],
    ['UInt16', true],
    ['Int64', true],
    ['Float32', true],
    ['Float64', true],
    ['Decimal(38, 9)', true],
    ['Bool', true],
    ['String', false],
    ['FixedString(8)', false],
    ['LowCardinality(String)', false],
    ['Nullable(String)', false],
    ['Date', false],
    ['DateTime', false],
    ["Enum8('A'=1)", false],
  ])('classifies %s as unquoted=%s', (type, expected) => {
    expect(isUnquotedLiteralType(type)).toBe(expected);
  });

  it('unwraps Nullable around a numeric type', () => {
    expect(isUnquotedLiteralType('Nullable(UInt32)')).toBe(true);
  });

  it('unwraps nested LowCardinality(Nullable(...))', () => {
    expect(isUnquotedLiteralType('LowCardinality(Nullable(Int8))')).toBe(true);
  });
});

describe('isComplexValueType', () => {
  it.each([
    ['Array(String)', true],
    ['Array(UInt16)', true],
    ['Tuple(String, UInt32)', true],
    ['Map(String, UInt64)', true],
    ['Nested(a UInt32)', true],
    ['Nullable(Array(String))', true],
    ['LowCardinality(String)', false],
    ['String', false],
    ['UInt16', false],
  ])('classifies %s as complex=%s', (type, expected) => {
    expect(isComplexValueType(type)).toBe(expected);
  });
});

describe('escapeSingleQuotedLiteral', () => {
  it('doubles single quotes', () => {
    expect(escapeSingleQuotedLiteral("O'Brien")).toBe("O''Brien");
  });

  it('escapes backslashes', () => {
    expect(escapeSingleQuotedLiteral('C:\\Users')).toBe('C:\\\\Users');
  });

  it('escapes backslash before doubling quotes (order matters)', () => {
    // Order: backslash first → `\\'`, then quote-doubling → `\\\''`.
    // Reversing would double-escape the backslash that the second pass
    // introduces while shielding a quote.
    expect(escapeSingleQuotedLiteral("\\'")).toBe("\\\\''");
  });

  it('leaves plain strings unchanged', () => {
    expect(escapeSingleQuotedLiteral('hello world')).toBe('hello world');
  });
});

describe('formatValueLiteral', () => {
  it('returns the bare value for numeric columns', () => {
    expect(formatValueLiteral('200', 'UInt16')).toBe('200');
  });

  it('returns the bare value for boolean columns', () => {
    expect(formatValueLiteral('true', 'Bool')).toBe('true');
  });

  it('quotes and escapes for String columns', () => {
    expect(formatValueLiteral("O'Brien", 'String')).toBe("'O''Brien'");
  });

  it('quotes (with escaping) when the type is unknown', () => {
    expect(formatValueLiteral("O'Brien", undefined)).toBe("'O''Brien'");
  });

  it('quotes Date/DateTime values', () => {
    expect(formatValueLiteral('2024-01-01', 'Date')).toBe("'2024-01-01'");
  });
});
