import { describe, expect, it } from 'vitest';
import { compareVersions, isDowngrade } from './version_compare.ts';

describe('compareVersions', () => {
  it.each([
    ['26.4', '26.5', -1],
    ['26.5', '26.4', 1],
    ['26.4', '26.4', 0],
    ['26.4', '26.4.0', 0],
    ['26.4', '26.4.1', -1],
    ['26.4.3.29', '26.4', 1],
    ['26.4.3.29', '26.4.3.30', -1],
    ['25.99', '26.0', -1],
  ])('compareVersions(%s, %s) === %i', (a, b, expected) => {
    expect(Math.sign(compareVersions(a, b))).toBe(expected);
  });
});

describe('isDowngrade', () => {
  it('returns false when no locked version is known', () => {
    expect(isDowngrade('26.4', undefined)).toBe(false);
  });

  it('treats "latest" as a non-downgrade', () => {
    expect(isDowngrade('latest', '26.5')).toBe(false);
  });

  it('detects strict downgrades against a more specific locked version', () => {
    expect(isDowngrade('26.4', '26.5.0.0')).toBe(true);
    expect(isDowngrade('26.4', '26.4.3.29')).toBe(false);
  });

  it('treats prefix matches as non-downgrades', () => {
    expect(isDowngrade('26.4', '26.4.3.29')).toBe(false);
  });
});
