import { describe, expect, test } from 'vitest';
import { binary, decimal128, int64, uint8 } from '@uwdata/flechette';
import { toArrowDataType } from '@noemata/frames-schema/values/arrow_type_spec.ts';
import { parseArrowTextValue } from '@noemata/table/parse_arrow_text_value.ts';

describe('parseArrowTextValue', () => {
  test('parses scalar and nested Arrow values', () => {
    expect([
      parseArrowTextValue('', toArrowDataType('utf8')),
      parseArrowTextValue('true', toArrowDataType('bool')),
      parseArrowTextValue('42', toArrowDataType('int32')),
      parseArrowTextValue(
        '{"items":["one",null]}',
        toArrowDataType({ struct: { items: { type: { list: { type: 'utf8' } } } } }),
      ),
    ]).toEqual([null, true, 42, { items: ['one', null] }]);
  });

  test('rejects text that does not match the declared Arrow type', () => {
    expect(() => parseArrowTextValue('yes', toArrowDataType('bool'))).toThrow(
      'expected "true" or "false"',
    );
    expect(() => parseArrowTextValue('many', toArrowDataType('int32'))).toThrow(
      'expected an integer',
    );
    expect(() => parseArrowTextValue('-1', uint8())).toThrow('outside the declared 8-bit range');
    expect(() => parseArrowTextValue('1.5', toArrowDataType('int32'))).toThrow(
      'expected an integer',
    );
  });

  test('preserves exact integers and scaled decimals', () => {
    expect([
      parseArrowTextValue('9007199254740993', int64()),
      parseArrowTextValue('1234567890123456.78', decimal128(18, 2)),
      parseArrowTextValue('1.2e3', decimal128(6, 1)),
      parseArrowTextValue('.5', decimal128(2, 1)),
      parseArrowTextValue('5.', decimal128(2, 1)),
    ]).toEqual([9007199254740993n, 123456789012345678n, 12000n, 5n, 50n]);
    expect(() => parseArrowTextValue('1.234', decimal128(4, 2))).toThrow(
      'exceeds the declared scale 2',
    );
    expect(() => parseArrowTextValue('1e1000000', decimal128(18, 2))).toThrow(
      'exceeds the declared precision 18',
    );
    expect(() => parseArrowTextValue('100', decimal128(18, -2))).toThrow(
      'requires precision 1-38 and scale 0-38',
    );
  });

  test('rejects binary CSV fields', () => {
    expect(() => parseArrowTextValue('abc', binary())).toThrow(
      'binary Arrow types are not supported for CSV input',
    );
  });
});
