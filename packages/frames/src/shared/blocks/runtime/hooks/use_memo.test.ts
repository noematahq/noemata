import { describe, expect, test, vi } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useMemo } from './use_memo.ts';
import { useRef } from './use_ref.ts';

describe('useMemo', () => {
  test('returns computed value', () => {
    const { hooks } = createTestHooks();

    const result = hooks.cycle(() => {
      return useMemo(() => 2 + 3, []);
    });

    expect(result).toBe(5);
  });

  test('caches value when deps are equal', () => {
    const factory = vi.fn(() => ({ value: 42 }));
    const { hooks } = createTestHooks();
    let result1: { value: number };
    let result2: { value: number };

    hooks.cycle(() => {
      result1 = useMemo(factory, [1]);
    });

    hooks.cycle(() => {
      result2 = useMemo(factory, [1]);
    });

    expect(factory).toHaveBeenCalledOnce();
    expect(result1!).toBe(result2!);
  });

  test('recomputes when deps change', () => {
    const factory = vi.fn((x: number) => x * 2);
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useMemo(() => factory(1), [1]);
    });

    hooks.cycle(() => {
      useMemo(() => factory(2), [2]);
    });

    expect(factory).toHaveBeenCalledTimes(2);
  });

  test('child scope allows nested hooks across deps changes', () => {
    const factory = vi.fn((x: number) => {
      const ref = useRef(x);
      return ref.current;
    });
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemo(() => factory(10), [1]));
    expect(r1).toBe(10);

    // Same deps — cached, factory not called again
    const r2 = hooks.cycle(() => useMemo(() => factory(20), [1]));
    expect(r2).toBe(10);
    expect(factory).toHaveBeenCalledTimes(1);

    // Deps changed — factory re-runs in child scope
    const r3 = hooks.cycle(() => useMemo(() => factory(30), [2]));
    expect(r3).toBe(10); // useRef persists in child scope — still 10
    expect(factory).toHaveBeenCalledTimes(2);
  });

  test('caches an undefined value', () => {
    const factory = vi.fn(() => undefined);
    const { hooks } = createTestHooks();

    hooks.cycle(() => useMemo(factory, [1]));
    hooks.cycle(() => useMemo(factory, [1]));

    expect(factory).toHaveBeenCalledOnce();
  });

  test('callback does not re-execute when deps are unchanged', () => {
    const factory = vi.fn(() => 42);
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useMemo(factory, ['stable']);
    });

    hooks.cycle(() => {
      useMemo(factory, ['stable']);
    });

    hooks.cycle(() => {
      useMemo(factory, ['stable']);
    });

    expect(factory).toHaveBeenCalledOnce();
  });
});
