import { describe, expect, test, vi } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useEffect } from './use_effect.ts';
import { useRef } from './use_ref.ts';
import { useState } from './use_state.ts';

describe('useEffect', () => {
  test('runs callback on first cycle', () => {
    const cb = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => {
        cb();
      }, []);
    });

    expect(cb).toHaveBeenCalledOnce();
  });

  test('does not re-run when deps are equal', () => {
    const cb = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => {
        cb();
      }, [1, 'a']);
    });

    hooks.cycle(() => {
      useEffect(() => {
        cb();
      }, [1, 'a']);
    });

    expect(cb).toHaveBeenCalledOnce();
  });

  test('re-runs when deps change', () => {
    const cb = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => {
        cb('first');
      }, [1]);
    });

    hooks.cycle(() => {
      useEffect(() => {
        cb('second');
      }, [2]);
    });

    expect(cb).toHaveBeenCalledTimes(2);
    expect(cb).toHaveBeenLastCalledWith('second');
  });

  test('cleanup called on deps change', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => cleanup, [1]);
    });

    expect(cleanup).not.toHaveBeenCalled();

    hooks.cycle(() => {
      useEffect(() => cleanup, [2]);
    });

    expect(cleanup).toHaveBeenCalledOnce();
  });

  test('cleanup called on dispose', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => cleanup, []);
    });

    hooks.dispose();
    expect(cleanup).toHaveBeenCalledOnce();
  });

  test('nested hooks in child scope work', () => {
    const { hooks } = createTestHooks();
    const values: number[] = [];

    hooks.cycle(() => {
      useEffect(() => {
        const ref = useRef(42);
        values.push(ref.current);
      }, []);
    });

    expect(values).toEqual([42]);
  });

  test('nested hooks in child scope persist across deps changes', () => {
    const { hooks } = createTestHooks();
    let setter: (v: number) => void;
    const captured: number[] = [];

    hooks.cycle(() => {
      useEffect(() => {
        const [, set] = useState(0);
        setter = set;
      }, ['dep-1']);
    });

    setter!(42);

    hooks.cycle(() => {
      useEffect(() => {
        const [value] = useState(0);
        captured.push(value);
      }, ['dep-2']);
    });

    // Child scope persists — useState value survives deps change
    expect(captured).toEqual([42]);
  });

  test('child scope effects cleaned up on parent dispose', () => {
    const innerCleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => {
        useEffect(() => innerCleanup, []);
      }, []);
    });

    hooks.dispose();

    // Inner effect's cleanup was called when parent disposed
    expect(innerCleanup).toHaveBeenCalledOnce();
  });
});
