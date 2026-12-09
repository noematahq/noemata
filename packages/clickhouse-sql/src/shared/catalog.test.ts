import { describe, expect, it } from 'vitest';
import { isScalarFunction } from './catalog.ts';

describe('catalog', () => {
  it('recognises the scalar functions ClickHouse ships', () => {
    expect(isScalarFunction('toStartOfInterval')).toBe(true);
    expect(isScalarFunction('noSuchFunction')).toBe(false);
  });
});
