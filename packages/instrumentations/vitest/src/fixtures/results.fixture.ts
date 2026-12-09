import { describe, expect, it } from 'vitest';

let retryAttempts = 0;

describe('arithmetic', () => {
  it('adds', () => {
    expect(1 + 1).toBe(2);
  });

  it('subtracts', () => {
    expect(2 - 1).toBe(0);
  });

  it.skip('multiplies', () => {});

  it.todo('divides');
});

it('passes on retry', { retry: 1 }, () => {
  retryAttempts += 1;
  expect(retryAttempts).toBe(2);
});
