import { describe, it, expect } from 'vitest';
import { isFragmentEqual } from './is_fragment_equal.ts';

describe('isFragmentEqual', () => {
  it('compares plain strings', () => {
    expect(isFragmentEqual('count()', 'count()')).toBe(true);
    expect(isFragmentEqual('count()', 'sum()')).toBe(false);
  });

  it('compares fragment objects without parameters', () => {
    expect(isFragmentEqual({ sql: 'count()' }, { sql: 'count()' })).toBe(true);
    expect(isFragmentEqual({ sql: 'count()' }, { sql: 'sum()' })).toBe(false);
  });

  it('compares string vs fragment object', () => {
    expect(isFragmentEqual('count()', { sql: 'count()' })).toBe(true);
  });

  it('normalizes parameter names', () => {
    const a = { sql: 'x = {p0:String}', parameters: { p0: 'foo' } };
    const b = { sql: 'x = {p1:String}', parameters: { p1: 'foo' } };
    expect(isFragmentEqual(a, b)).toBe(true);
  });

  it('detects different parameter values', () => {
    const a = { sql: 'x = {p0:String}', parameters: { p0: 'foo' } };
    const b = { sql: 'x = {p0:String}', parameters: { p0: 'bar' } };
    expect(isFragmentEqual(a, b)).toBe(false);
  });

  it('detects different SQL structure', () => {
    const a = { sql: 'x = {p0:String}', parameters: { p0: 'foo' } };
    const b = { sql: 'y = {p0:String}', parameters: { p0: 'foo' } };
    expect(isFragmentEqual(a, b)).toBe(false);
  });

  it('detects different parameter types', () => {
    const a = { sql: 'x = {p0:String}', parameters: { p0: 'foo' } };
    const b = { sql: 'x = {p0:UInt8}', parameters: { p0: 'foo' } };
    expect(isFragmentEqual(a, b)).toBe(false);
  });
});
