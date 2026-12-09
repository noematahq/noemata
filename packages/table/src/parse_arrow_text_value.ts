import type { DataType } from '@uwdata/flechette';
import { Type } from '@uwdata/flechette';

/** Parse one textual field according to its declared Arrow data type. */
export function parseArrowTextValue(value: string, type: DataType): unknown {
  if (value === '') {
    return null;
  }
  if (type.typeId === Type.Dictionary) {
    return parseArrowTextValue(value, type.dictionary);
  }
  switch (type.typeId) {
    case Type.Bool:
      if (value === 'true') {
        return true;
      }
      if (value === 'false') {
        return false;
      }
      throw new TypeError(`expected "true" or "false", received "${value}"`);
    case Type.Int:
      return parseInteger(value, type.bitWidth, type.signed);
    case Type.Float: {
      const number = Number(value);
      if (!Number.isFinite(number)) {
        throw new TypeError(`expected a number, received "${value}"`);
      }
      return number;
    }
    case Type.Decimal:
      return parseDecimal(value, type.precision, type.scale, type.bitWidth);
    case Type.Binary:
    case Type.LargeBinary:
    case Type.FixedSizeBinary:
    case Type.BinaryView:
      throw new TypeError('binary Arrow types are not supported for CSV input');
    case Type.Date:
    case Type.Timestamp: {
      const number = Number(value);
      return Number.isFinite(number) ? number : new Date(value);
    }
    case Type.List:
    case Type.LargeList:
    case Type.ListView:
    case Type.LargeListView:
    case Type.FixedSizeList:
    case Type.Struct:
    case Type.Map:
    case Type.Union:
    case Type.RunEndEncoded:
      return JSON.parse(value) as unknown;
    default:
      return value;
  }
}

function parseInteger(value: string, bitWidth: number, signed: boolean): number | bigint {
  if (!/^[+-]?\d+$/.test(value)) {
    throw new TypeError(`expected an integer, received "${value}"`);
  }
  const integer = BigInt(value);
  const width = BigInt(bitWidth);
  const minimum = signed ? -(1n << (width - 1n)) : 0n;
  const maximum = signed ? (1n << (width - 1n)) - 1n : (1n << width) - 1n;
  if (integer < minimum || integer > maximum) {
    throw new TypeError(`integer "${value}" is outside the declared ${bitWidth}-bit range`);
  }
  return bitWidth === 64 ? integer : Number(integer);
}

function parseDecimal(value: string, precision: number, scale: number, bitWidth: number): bigint {
  const match = /^([+-]?)(?:(\d+)(?:\.(\d*))?|\.(\d+))(?:[eE]([+-]?\d+))?$/.exec(value);
  if (!match) {
    throw new TypeError(`expected a decimal, received "${value}"`);
  }

  const [, sign, matchedInteger, matchedFraction, fractionWithoutInteger, matchedExponent] = match;
  const integerPart = matchedInteger ?? '0';
  const fractionalPart = matchedFraction ?? fractionWithoutInteger ?? '';
  const exponentText = matchedExponent ?? '0';
  let coefficient = BigInt(`${sign}${integerPart}${fractionalPart}`);
  const maximumPrecision = decimalMaximumPrecision(bitWidth);
  if (
    !Number.isInteger(precision) ||
    precision < 1 ||
    precision > maximumPrecision ||
    !Number.isInteger(scale) ||
    scale < 0 ||
    scale > maximumPrecision
  ) {
    throw new TypeError(
      `decimal type requires precision 1-${maximumPrecision} and scale 0-${maximumPrecision}`,
    );
  }
  const shift = Number(exponentText) - fractionalPart.length + scale;
  if (!Number.isSafeInteger(shift)) {
    throw new TypeError(`decimal "${value}" has an unsupported exponent`);
  }
  const coefficientDigits = (coefficient < 0n ? -coefficient : coefficient).toString().length;
  if (shift >= 0) {
    if (coefficient !== 0n && coefficientDigits + shift > precision) {
      throw new TypeError(`decimal "${value}" exceeds the declared precision ${precision}`);
    }
    coefficient *= 10n ** BigInt(shift);
  } else {
    if (coefficient === 0n) {
      return 0n;
    }
    if (-shift >= coefficientDigits) {
      throw new TypeError(`decimal "${value}" exceeds the declared scale ${scale}`);
    }
    const divisor = 10n ** BigInt(-shift);
    if (coefficient % divisor !== 0n) {
      throw new TypeError(`decimal "${value}" exceeds the declared scale ${scale}`);
    }
    coefficient /= divisor;
  }

  const digits = (coefficient < 0n ? -coefficient : coefficient).toString().length;
  if (digits > precision) {
    throw new TypeError(`decimal "${value}" exceeds the declared precision ${precision}`);
  }
  const width = BigInt(bitWidth);
  const minimum = -(1n << (width - 1n));
  const maximum = (1n << (width - 1n)) - 1n;
  if (coefficient < minimum || coefficient > maximum) {
    throw new TypeError(`decimal "${value}" is outside the declared ${bitWidth}-bit range`);
  }
  return coefficient;
}

function decimalMaximumPrecision(bitWidth: number): number {
  switch (bitWidth) {
    case 32:
      return 9;
    case 64:
      return 18;
    case 128:
      return 38;
    case 256:
      return 76;
    default:
      throw new TypeError(`unsupported decimal bit width ${bitWidth}`);
  }
}
