import { describe, expect, test } from 'vitest';
import { parseCases, parseConcurrency, parseMaxWindow } from './options.ts';
import { defaultTestConfiguration } from './configuration.ts';

describe('parseMaxWindow', () => {
  test('defaults to 15 minutes and parses a duration', () => {
    expect([parseMaxWindow(undefined), parseMaxWindow('1h')]).toEqual([900_000, 3_600_000]);
  });

  test('rejects a value that is not a duration', () => {
    expect(() => parseMaxWindow('now-1h')).toThrow(/--window must be a duration/);
  });
});

describe('parseCases', () => {
  test('parses a JSON object with a route string', () => {
    expect(
      parseCases(['{"route":"services/checkout","params":{"ServiceName":"checkout"}}']),
    ).toEqual([{ route: 'services/checkout', params: { ServiceName: 'checkout' } }]);
  });

  test('rejects invalid JSON', () => {
    expect(() => parseCases(['{not json'])).toThrow(/not valid JSON/);
  });

  test('rejects an object without a route string', () => {
    expect(() => parseCases(['{"params":{}}'])).toThrow(/must be a JSON object with a "route"/);
  });
});

describe('parseConcurrency', () => {
  test('defaults to four concurrent tests for CLI runs and online hooks', () => {
    expect([parseConcurrency(undefined), defaultTestConfiguration().concurrency]).toEqual([4, 4]);
  });

  test('parses a positive integer', () => {
    expect([parseConcurrency('1'), parseConcurrency('4')]).toEqual([1, 4]);
  });

  test.each(['0', '-3', '1.5', 'abc', ''])('rejects %j', (input) => {
    expect(() => parseConcurrency(input)).toThrow(/positive integer/);
  });
});
