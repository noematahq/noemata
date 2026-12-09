import { describe, expect, test } from 'vitest';
import {
  kolmogorovSF,
  logGamma,
  mean,
  median,
  medianInPlace,
  regularizedIncompleteBeta,
  robustScale,
  sortedMedian,
  studentTTwoSidedP,
  twoSampleKSTest,
  welchPValue,
} from './stat.ts';

describe('special functions', () => {
  test('logGamma matches known values', () => {
    expect(logGamma(5)).toBeCloseTo(Math.log(24), 10);
    expect(logGamma(1)).toBeCloseTo(0, 10);
    expect(logGamma(0.5)).toBeCloseTo(Math.log(Math.sqrt(Math.PI)), 10);
  });

  test('regularizedIncompleteBeta matches the Beta(2,3) CDF', () => {
    expect(regularizedIncompleteBeta(2, 3, 0.5)).toBeCloseTo(0.6875, 8);
    expect(regularizedIncompleteBeta(2, 3, 0)).toBe(0);
    expect(regularizedIncompleteBeta(2, 3, 1)).toBe(1);
  });

  test('studentTTwoSidedP matches reference values', () => {
    expect(studentTTwoSidedP(2, 10)).toBeCloseTo(0.073388, 5);
    expect(studentTTwoSidedP(12.706, 1)).toBeCloseTo(0.05, 3);
    expect(studentTTwoSidedP(0, 30)).toBe(1);
  });

  test('studentTTwoSidedP maps an undefined statistic to no evidence', () => {
    expect(studentTTwoSidedP(NaN, 10)).toBe(1);
    expect(studentTTwoSidedP(2, NaN)).toBe(1);
    expect(studentTTwoSidedP(Infinity, 10)).toBe(0);
  });

  test('kolmogorovSF matches the classic critical value', () => {
    expect(kolmogorovSF(1.36)).toBeCloseTo(0.049, 2);
    expect(kolmogorovSF(0.1)).toBe(1);
    expect(kolmogorovSF(3)).toBeLessThan(1e-6);
  });
});

describe('tests', () => {
  test('welchPValue is indifferent to no difference and certain about separated groups', () => {
    expect(welchPValue(0, 1 / 20, 19, 1 / 20, 19)).toBe(1);
    expect(welchPValue(10, 1 / 30, 29, 1 / 30, 29)).toBeLessThan(1e-12);
  });

  test('welchPValue floors the standard error instead of dividing by zero', () => {
    expect(welchPValue(0, 0, 9, 0, 9)).toBe(1);
    expect(welchPValue(1, 0, 9, 0, 9)).toBeLessThan(1e-100);
  });

  test('welchPValue treats invalid variance contributions as no evidence', () => {
    expect(welchPValue(1, NaN, 9, 1, 9)).toBe(1);
    expect(welchPValue(1, 1, 0, 1, 9)).toBe(1);
  });

  test('twoSampleKSTest separates disjoint samples and accepts identical ones', () => {
    const low = Array.from({ length: 20 }, (_, i) => i);
    const high = Array.from({ length: 20 }, (_, i) => i + 100);
    expect(twoSampleKSTest(low, high)).toBeLessThan(1e-6);
    expect(twoSampleKSTest(low, low)).toBe(1);
    expect(twoSampleKSTest(Float64Array.from(low), Float64Array.from(high))).toBe(
      twoSampleKSTest(low, high),
    );
  });
});

describe('robust summaries', () => {
  test('median handles odd, even, and empty inputs', () => {
    expect(median([3, 1, 2])).toBe(2);
    expect(median([4, 1, 2, 3])).toBe(2.5);
    expect(median([])).toBeNaN();
  });

  test('median reads a typed array without reordering it', () => {
    const values = Float64Array.of(4, 1, 3, 2);
    expect(median(values)).toBe(2.5);
    expect(values).toEqual(Float64Array.of(4, 1, 3, 2));
  });

  test('medianInPlace sorts its input ascending', () => {
    const values = Float64Array.of(5, 1, 4, 2, 3);
    expect(medianInPlace(values)).toBe(3);
    expect(values).toEqual(Float64Array.of(1, 2, 3, 4, 5));
    expect(medianInPlace(new Float64Array())).toBeNaN();
  });

  test('sortedMedian reads the middle of sorted input', () => {
    expect(sortedMedian([1, 2, 3])).toBe(2);
    expect(sortedMedian(Float64Array.of(1, 2, 3, 10))).toBe(2.5);
    expect(sortedMedian([])).toBeNaN();
  });

  test('mean averages arrays and typed arrays', () => {
    expect(mean([1, 2, 6])).toBe(3);
    expect(mean(Float64Array.of(1, 2, 6))).toBe(3);
  });

  test('robustScale estimates σ under normal-ish spread', () => {
    expect(robustScale([1, 2, 3, 4, 5], 3)).toBeCloseTo(1.4826, 4);
    expect(robustScale(Float64Array.of(1, 2, 3, 4, 5), 3)).toBeCloseTo(1.4826, 4);
  });
});
