import { describe, expect, test } from 'vitest';
import { pending, rejected, resolved } from '../async_value.ts';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { useAsyncValue } from './use_async_value.ts';

describe('useAsyncValue', () => {
  describe('single value', () => {
    test('returns value for resolved', () => {
      expect(useAsyncValue(resolved(42))).toBe(42);
    });

    test('throws error for rejected', () => {
      const err = new Error('fail');
      expect(() => useAsyncValue(rejected(err))).toThrow(err);
    });

    test('throws BlockSuspendSignal for pending', () => {
      expect(() => useAsyncValue(pending())).toThrow(BlockSuspendSignal);
    });
  });

  describe('array', () => {
    test('returns tuple for all resolved', () => {
      const [a, b, c] = useAsyncValue([resolved('hello'), resolved(42), resolved(true)]);
      expect(a).toBe('hello');
      expect(b).toBe(42);
      expect(c).toBe(true);
    });

    test('throws BlockSuspendSignal if any value is pending', () => {
      expect(() => useAsyncValue([resolved('ok'), pending(), resolved(42)])).toThrow(
        BlockSuspendSignal,
      );
    });

    test('throws error if any value is rejected', () => {
      const err = new Error('fail');
      expect(() => useAsyncValue([resolved('ok'), rejected(err), resolved(42)])).toThrow(err);
    });

    test('error takes priority over pending', () => {
      const err = new Error('fail');
      expect(() => useAsyncValue([pending(), rejected(err), resolved(42)])).toThrow(err);
    });

    test('throws AggregateError when multiple values are rejected', () => {
      const err1 = new Error('first');
      const err2 = new Error('second');
      expect(() => useAsyncValue([rejected(err1), rejected(err2)])).toThrow(AggregateError);

      try {
        useAsyncValue([rejected(err1), rejected(err2)]);
      } catch (e) {
        const agg = e as AggregateError;
        expect(agg.errors).toEqual([err1, err2]);
        expect(agg.message).toBe('2 async values rejected');
      }
    });

    test('throws error directly when only one value is rejected', () => {
      const err = new Error('only');
      expect(() => useAsyncValue([resolved('ok'), rejected(err), resolved(42)])).toThrow(err);
    });
  });
});
