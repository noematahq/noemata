import { describe, expect, test } from 'vitest';
import { elementResult, delegateResult, nullResult } from './reducer.ts';
import { Context } from './context/context.ts';

describe('elementResult', () => {
  test('passes element as children', () => {
    const result = elementResult({ '@element/card': { title: 'Hello' } });
    expect(result.children).toEqual({ '@element/card': { title: 'Hello' } });
    expect(result.context).toBeUndefined();
  });

  test('passes optional context through', () => {
    const result = elementResult({ '@element/card': {} }, new Context());
    expect(result.context).toBeDefined();
  });
});

describe('delegateResult', () => {
  test('passes block as children', () => {
    const result = delegateResult({ '@block/panel': { title: 'Hello' } });
    expect(result.children).toEqual({ '@block/panel': { title: 'Hello' } });
    expect(result.context).toBeUndefined();
  });
});

describe('nullResult', () => {
  test('returns null children', () => {
    const result = nullResult();
    expect(result.children).toBeNull();
    expect(result.context).toBeUndefined();
  });
});
