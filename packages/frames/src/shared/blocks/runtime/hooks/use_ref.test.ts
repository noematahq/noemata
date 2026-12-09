import { describe, expect, test } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useRef } from './use_ref.ts';

describe('useRef', () => {
  test('returns initial value', () => {
    const { hooks } = createTestHooks();

    const result = hooks.cycle(() => {
      const ref = useRef(42);
      return ref.current;
    });

    expect(result).toBe(42);
  });

  test('stable reference across cycles', () => {
    const { hooks } = createTestHooks();
    let ref1: { current: number };
    let ref2: { current: number };

    hooks.cycle(() => {
      ref1 = useRef(0);
    });

    hooks.cycle(() => {
      ref2 = useRef(0);
    });

    expect(ref1!).toBe(ref2!);
  });

  test('mutations persist across cycles', () => {
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      const ref = useRef(0);
      ref.current = 42;
    });

    const value = hooks.cycle(() => {
      const ref = useRef(0);
      return ref.current;
    });

    expect(value).toBe(42);
  });
});
