import { describe, expect, test } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useState } from './use_state.ts';

describe('useState', () => {
  test('returns initial value', () => {
    const { hooks } = createTestHooks();

    const result = hooks.cycle(() => {
      const [value] = useState(42);
      return value;
    });

    expect(result).toBe(42);
  });

  test('setter updates value on next cycle', () => {
    const { hooks } = createTestHooks();
    let setter: (v: number) => void;

    hooks.cycle(() => {
      const [, set] = useState(0);
      setter = set;
    });

    setter!(10);

    const value = hooks.cycle(() => {
      const [v] = useState(0);
      return v;
    });

    expect(value).toBe(10);
  });

  test('functional setter receives current value', () => {
    const { hooks } = createTestHooks();
    let setter: (fn: (prev: number) => number) => void;

    hooks.cycle(() => {
      const [, set] = useState(5);
      setter = set;
    });

    setter!((prev) => prev + 10);

    const value = hooks.cycle(() => {
      const [v] = useState(0);
      return v;
    });

    expect(value).toBe(15);
  });

  test('setter triggers zone invalidation', () => {
    const { hooks, onInvalidate } = createTestHooks();
    let setter: (v: number) => void;

    hooks.cycle(() => {
      const [, set] = useState(0);
      setter = set;
    });

    setter!(1);
    expect(onInvalidate).toHaveBeenCalled();
  });

  test('setter is referentially stable across cycles', () => {
    const { hooks } = createTestHooks();
    let setter1: (v: number) => void;
    let setter2: (v: number) => void;

    hooks.cycle(() => {
      const [, set] = useState(0);
      setter1 = set;
    });

    hooks.cycle(() => {
      const [, set] = useState(0);
      setter2 = set;
    });

    expect(setter1!).toBe(setter2!);
  });
});
