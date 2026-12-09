import { describe, expect, test } from 'vitest';
import { applyTimerangeTransform } from './apply_timerange_transform.ts';

describe('applyTimerangeTransform', () => {
  const base = { start: 1000, end: 2000 };

  test('shift moves both bounds forward', () => {
    const result = applyTimerangeTransform(base, {
      shift: { value: 5, unit: 'seconds' },
    });
    expect(result).toEqual({ start: 6000, end: 7000 });
  });

  test('shift with negative value moves both bounds backward', () => {
    const result = applyTimerangeTransform(base, {
      shift: { value: -1, unit: 'seconds' },
    });
    expect(result).toEqual({ start: 0, end: 1000 });
  });

  test('expand grows symmetrically', () => {
    const result = applyTimerangeTransform(base, {
      expand: { value: 500, unit: 'milliseconds' },
    });
    expect(result).toEqual({ start: 500, end: 2500 });
  });

  test('window keeps the end and spans the interval back from it', () => {
    const result = applyTimerangeTransform(base, {
      window: { value: 5, unit: 'seconds' },
    });
    expect(result).toEqual({ start: -3000, end: 2000 });
  });

  test('window shorter than the current one shrinks it from the start', () => {
    const result = applyTimerangeTransform(base, {
      window: { value: 250, unit: 'milliseconds' },
    });
    expect(result).toEqual({ start: 1750, end: 2000 });
  });

  test('expand with larger interval can produce negative start', () => {
    const result = applyTimerangeTransform(base, {
      expand: { value: 2, unit: 'seconds' },
    });
    expect(result).toEqual({ start: -1000, end: 4000 });
  });

  test('previous_period shifts by the comparison offset', () => {
    const result = applyTimerangeTransform(
      { ...base, comparison: { value: -1, unit: 'seconds' } },
      { shift: 'previous_period' },
    );
    expect(result).toEqual({ start: 0, end: 1000 });
  });

  test('previous_period without a comparison is the empty window at the start', () => {
    const result = applyTimerangeTransform(base, { shift: 'previous_period' });
    expect(result).toEqual({ start: 1000, end: 1000 });
  });
});
