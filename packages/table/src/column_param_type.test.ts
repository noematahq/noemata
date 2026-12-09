import {
  bool,
  decimal,
  dictionary,
  float64,
  int,
  int32,
  int64,
  largeUtf8,
  timestamp,
  utf8,
  utf8View,
} from '@uwdata/flechette';
import { describe, expect, it } from 'vitest';
import { columnParamType } from '@noemata/table/column_param_type.ts';

describe('columnParamType', () => {
  it('maps string types to string', () => {
    expect(columnParamType(utf8())).toBe('string');
    expect(columnParamType(largeUtf8())).toBe('string');
    expect(columnParamType(utf8View())).toBe('string');
  });

  it('maps booleans and floats', () => {
    expect(columnParamType(bool())).toBe('bool');
    expect(columnParamType(float64())).toBe('float64');
  });

  it('maps integers by width and signedness', () => {
    expect(columnParamType(int32())).toBe('int32');
    expect(columnParamType(int64())).toBe('int64');
    expect(columnParamType(int(16, true))).toBe('int32');
    expect(columnParamType(int(32, false))).toBe('uint32');
    expect(columnParamType(int(64, false))).toBe('uint64');
  });

  it('unwraps a dictionary (LowCardinality) to its value type', () => {
    expect(columnParamType(dictionary(utf8()))).toBe('string');
    expect(columnParamType(dictionary(int32()))).toBe('int32');
  });

  it('returns undefined for temporal, decimal, and other unbindable types', () => {
    expect(columnParamType(timestamp())).toBeUndefined();
    expect(columnParamType(decimal(18, 4))).toBeUndefined();
  });
});
