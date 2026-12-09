import { describe, expect, test } from 'vitest';
import { axisTickFormat, buildScaleOptions, buildTickFormat } from './build_scale_options.ts';

describe('buildScaleOptions', () => {
  test('returns undefined when no options are given', () => {
    expect(buildScaleOptions(undefined)).toBeUndefined();
  });

  test('returns undefined when all options are empty', () => {
    expect(buildScaleOptions({})).toBeUndefined();
  });

  test('forwards label, type, domain, scheme, and legend', () => {
    expect(
      buildScaleOptions({
        label: 'Latency',
        type: 'log',
        domain: [1, 1000],
        scheme: 'turbo',
        unknown: '#eeeeee',
        legend: 'ramp',
      }),
    ).toEqual({
      label: 'Latency',
      type: 'log',
      domain: [1, 1000],
      scheme: 'turbo',
      unknown: '#eeeeee',
      legend: 'ramp',
    });
  });

  test("translates `axis: false` to Plot's `axis: null`", () => {
    expect(buildScaleOptions({ axis: false })).toEqual({ axis: null });
  });

  test('omits `axis` when it is true (Plot default)', () => {
    expect(buildScaleOptions({ axis: true })).toBeUndefined();
  });

  test('passes an axis anchor string through to Plot', () => {
    expect(buildScaleOptions({ axis: 'top' })).toEqual({ axis: 'top' });
    expect(buildScaleOptions({ axis: 'right' })).toEqual({ axis: 'right' });
  });

  test('includes only the explicitly-set fields', () => {
    expect(buildScaleOptions({ label: 'X' })).toEqual({ label: 'X' });
  });

  test('wires `format` to a `tickFormat` function for axis scales', () => {
    const result = buildScaleOptions({ format: 'percent' });
    expect(result).toBeDefined();
    expect(typeof result?.tickFormat).toBe('function');
    const tickFormat = result?.tickFormat as (value: unknown) => string;
    expect(tickFormat(0.42)).toBe('42%');
  });

  test('omits `tickFormat` when no `format` is set', () => {
    expect(buildScaleOptions({ label: 'X' })?.tickFormat).toBeUndefined();
  });
});

describe('buildTickFormat', () => {
  test('formats numbers with the resolved formatter', () => {
    expect(buildTickFormat('percent')(0.25)).toBe('25%');
    expect(buildTickFormat('duration')(1500)).toBe('1.5s');
  });

  test('unwraps `Date` to ms for duration-style formatters', () => {
    const epoch = new Date(0);
    // 0ms → "0ms"
    expect(buildTickFormat('duration')(epoch)).toBe('0ms');
  });

  test('coerces numeric strings to numbers', () => {
    expect(buildTickFormat('percent')('0.5')).toBe('50%');
  });

  test('passes through non-numeric strings unchanged', () => {
    expect(buildTickFormat('percent')('error')).toBe('error');
  });

  test('returns empty string for null and undefined', () => {
    expect(buildTickFormat('percent')(null)).toBe('');
    expect(buildTickFormat('percent')(undefined)).toBe('');
  });

  test('falls back to String() for other types', () => {
    expect(buildTickFormat('percent')(true as unknown)).toBe('true');
  });
});

describe('axisTickFormat', () => {
  const categories = () => ['cluster,ns,cart', 'cluster,ns,frontend'];

  test('removes the prefix shared by string categories', () => {
    const format = axisTickFormat(undefined, categories);
    expect(categories().map((value) => format?.(value))).toEqual(['cart', 'frontend']);
  });

  test('uses the authored format instead', () => {
    const format = axisTickFormat({ format: { number: { decimals: 0 } } }, categories);
    expect(format?.('2.4')).toBe('2');
  });

  test('skips reading values on numeric and time scales', () => {
    const values = () => {
      throw new Error('read values');
    };
    expect([
      axisTickFormat({ type: 'linear' }, values),
      axisTickFormat({ type: 'utc' }, values),
    ]).toEqual([null, null]);
  });

  test('returns null for non-string values or no shared prefix', () => {
    expect(axisTickFormat(undefined, () => [1, 2])).toBeNull();
    expect(axisTickFormat({ type: 'band' }, () => ['cart', 'frontend'])).toBeNull();
  });
});
