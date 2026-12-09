import { describe, expect, test } from 'vitest';
import { collectErrorMessages, describeError, ensureError, someError } from './error.ts';

describe('ensureError', () => {
  test('returns an Error unchanged', () => {
    const error = new Error('boom');
    expect(ensureError(error)).toBe(error);
  });

  test('wraps a non-Error in its string form', () => {
    expect(ensureError('boom').message).toBe('boom');
    expect(ensureError(42).message).toBe('42');
  });
});

describe('collectErrorMessages', () => {
  test('returns a plain error message', () => {
    expect(collectErrorMessages(new Error('boom'))).toEqual(['boom']);
  });

  test('returns nothing for null/undefined', () => {
    expect(collectErrorMessages(undefined)).toEqual([]);
    expect(collectErrorMessages(null)).toEqual([]);
  });

  test('stringifies a non-Error throw', () => {
    expect(collectErrorMessages('boom')).toEqual(['boom']);
  });

  test('collapses identical messages behind an AggregateError summary', () => {
    const cause = new AggregateError(
      [new Error("Unknown table 'system.x'"), new Error("Unknown table 'system.x'")],
      '2 async values rejected',
    );
    expect(collectErrorMessages(cause)).toEqual(["Unknown table 'system.x'"]);
  });

  test('lists distinct child messages of an AggregateError', () => {
    const cause = new AggregateError([new Error('first'), new Error('second')], 'summary');
    expect(collectErrorMessages(cause)).toEqual(['first', 'second']);
  });

  test('descends past an empty-message wrapper to the informative leaf', () => {
    const connect = new AggregateError([new Error('connect ECONNREFUSED 127.0.0.1:8123')], '');
    const wrapper = new Error('', { cause: connect });
    expect(collectErrorMessages(wrapper)).toEqual(['connect ECONNREFUSED 127.0.0.1:8123']);
  });

  test('stops at the outermost non-empty message on a branch', () => {
    const inner = new Error('root cause');
    const outer = new Error('handler context', { cause: inner });
    expect(collectErrorMessages(outer)).toEqual(['handler context']);
  });

  test('terminates on a self-referential cause cycle', () => {
    const a = new Error('');
    a.cause = a;
    expect(collectErrorMessages(a)).toEqual([]);
  });

  test('terminates on a mutual empty-message cause cycle', () => {
    const a = new Error('');
    const b = new Error('', { cause: a });
    a.cause = b;
    expect(collectErrorMessages(a)).toEqual([]);
  });

  test('terminates on an AggregateError that contains itself', () => {
    const aggregate = new AggregateError([new Error('real leaf')], '');
    aggregate.errors.push(aggregate);
    expect(collectErrorMessages(aggregate)).toEqual(['real leaf']);
  });
});

describe('describeError', () => {
  test('returns the fallback when nothing informative is found', () => {
    expect(describeError(undefined)).toBe('Unknown error');
    expect(describeError(undefined, 'Runtime error')).toBe('Runtime error');
  });

  test('returns the lone message', () => {
    expect(describeError(new Error('boom'))).toBe('boom');
  });

  test('renders several distinct failures as a bulleted list', () => {
    const cause = new AggregateError([new Error('first'), new Error('second')], 'summary');
    expect(describeError(cause)).toBe('2 errors:\n  - first\n  - second');
  });
});

describe('someError', () => {
  class Marker extends Error {}
  const isMarker = (error: unknown): boolean => error instanceof Marker;

  test('matches the error itself', () => {
    expect(someError(new Marker('boom'), isMarker)).toBe(true);
  });

  test('reports no match rather than throwing on a non-error', () => {
    expect(someError('boom', isMarker)).toBe(false);
    expect(someError(null, isMarker)).toBe(false);
  });

  test('finds a match inside an AggregateError', () => {
    const aggregate = new AggregateError([new Error('other'), new Marker('boom')], 'batch failed');
    expect(someError(aggregate, isMarker)).toBe(true);
  });

  test('finds a match down a cause chain', () => {
    const wrapped = new Error('outer', {
      cause: new Error('inner', { cause: new Marker('root') }),
    });
    expect(someError(wrapped, isMarker)).toBe(true);
  });

  test('finds a match nested in a cause inside an aggregate', () => {
    const aggregate = new AggregateError(
      [new Error('wrapper', { cause: new Marker('root') })],
      'batch failed',
    );
    expect(someError(aggregate, isMarker)).toBe(true);
  });

  test('returns false when nothing in the tree matches', () => {
    const aggregate = new AggregateError(
      [new Error('a', { cause: new Error('b') }), new Error('c')],
      'batch failed',
    );
    expect(someError(aggregate, isMarker)).toBe(false);
  });

  test('terminates on a cyclic cause chain', () => {
    const first = new Error('first');
    const second = new Error('second', { cause: first });
    first.cause = second;
    expect(someError(first, isMarker)).toBe(false);
  });
});
