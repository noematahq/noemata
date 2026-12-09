import { describe, expect, test, vi } from 'vitest';
import { createTestHooks } from './hooks_test_utils.ts';
import { useEffect } from './use_effect.ts';
import { useMemoArray } from './use_memo_array.ts';
import { useRef } from './use_ref.ts';
import { useState } from './use_state.ts';

describe('useMemoArray', () => {
  test('computes a value for every item', () => {
    const { hooks } = createTestHooks();

    const result = hooks.cycle(() => useMemoArray([1, 2, 3], (item) => item * 2, []));

    expect(result).toEqual([2, 4, 6]);
  });

  test('returns an empty array for empty input', () => {
    const factory = vi.fn();
    const { hooks } = createTestHooks();

    const result = hooks.cycle(() => useMemoArray<number, number>([], factory, []));

    expect(result).toEqual([]);
    expect(factory).not.toHaveBeenCalled();
  });

  test('reuses cached value when item identity is stable', () => {
    const item = { id: 1 };
    const factory = vi.fn((x: { id: number }) => ({ doubled: x.id * 2 }));
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([item], factory, []));
    const r2 = hooks.cycle(() => useMemoArray([item], factory, []));

    expect(factory).toHaveBeenCalledOnce();
    expect(r1[0]).toBe(r2[0]);
  });

  test('only re-runs callback for items whose identity changed', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const c = { id: 'c' };
    const bPrime = { id: 'b' };
    const factory = vi.fn((x: { id: string }) => ({ ...x }));
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([a, b, c], factory, []));
    expect(factory).toHaveBeenCalledTimes(3);

    const r2 = hooks.cycle(() => useMemoArray([a, bPrime, c], factory, []));

    expect(factory).toHaveBeenCalledTimes(4);
    expect(r2[0]).toBe(r1[0]);
    expect(r2[2]).toBe(r1[2]);
    expect(r2[1]).not.toBe(r1[1]);
  });

  test('passes the item index to the callback', () => {
    const { hooks } = createTestHooks();
    const seen: Array<[string, number]> = [];

    hooks.cycle(() => {
      useMemoArray(
        ['a', 'b', 'c'],
        (item, idx) => {
          seen.push([item, idx]);
          return idx;
        },
        [],
      );
    });

    expect(seen).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 2],
    ]);
  });

  test('grows when the array gets longer — only computes new entries', () => {
    const factory = vi.fn((x: number) => x * 10);
    const { hooks } = createTestHooks();

    hooks.cycle(() => useMemoArray([1, 2], factory, []));
    expect(factory).toHaveBeenCalledTimes(2);

    const r = hooks.cycle(() => useMemoArray([1, 2, 3, 4], factory, []));

    expect(r).toEqual([10, 20, 30, 40]);
    expect(factory).toHaveBeenCalledTimes(4);
  });

  test('shrinks when the array gets shorter — disposes trailing scopes', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useMemoArray(
        [1, 2, 3],
        (item) => {
          useEffect(() => cleanup, []);
          return item;
        },
        [],
      );
    });

    expect(cleanup).not.toHaveBeenCalled();

    hooks.cycle(() => {
      useMemoArray(
        [1],
        (item) => {
          useEffect(() => cleanup, []);
          return item;
        },
        [],
      );
    });

    expect(cleanup).toHaveBeenCalledTimes(2);
  });

  test('disposes all child scopes when parent hooks dispose', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useMemoArray(
        [1, 2, 3],
        (item) => {
          useEffect(() => cleanup, []);
          return item;
        },
        [],
      );
    });

    hooks.dispose();

    expect(cleanup).toHaveBeenCalledTimes(3);
  });

  test('nested useRef state persists across cycles when item identity is stable', () => {
    const item = { id: 'a' };
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() =>
      useMemoArray(
        [item],
        () => {
          const ref = useRef(100);
          ref.current += 1;
          return ref.current;
        },
        [],
      ),
    );

    const r2 = hooks.cycle(() =>
      useMemoArray(
        [item],
        () => {
          const ref = useRef(100);
          ref.current += 1;
          return ref.current;
        },
        [],
      ),
    );

    // Cached — callback didn't re-run, so ref didn't increment.
    expect(r1).toEqual([101]);
    expect(r2).toEqual([101]);
  });

  test('resets nested hooks when the item at a position changes', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();
    const captured: number[] = [];

    hooks.cycle(() => {
      useMemoArray(
        [{ id: 'a' }],
        (item) => {
          const [value] = useState(item.id.charCodeAt(0));
          useEffect(() => cleanup, []);
          captured.push(value);
          return value;
        },
        [],
      );
    });

    expect(captured).toEqual([97]); // 'a'

    hooks.cycle(() => {
      useMemoArray(
        [{ id: 'z' }],
        (item) => {
          const [value] = useState(item.id.charCodeAt(0));
          useEffect(() => cleanup, []);
          captured.push(value);
          return value;
        },
        [],
      );
    });

    // Item changed identity → scope reset → useState re-initialized.
    expect(captured).toEqual([97, 122]); // 'a', 'z'
    // Previous useEffect cleanup ran when the scope was reset.
    expect(cleanup).toHaveBeenCalledOnce();
  });

  test('does not reset nested hooks when only shared deps change', () => {
    const item = { id: 'stable' };
    const { hooks } = createTestHooks();
    const captured: number[] = [];

    hooks.cycle(() => {
      useMemoArray(
        [item],
        () => {
          const [value] = useState(42);
          captured.push(value);
          return value;
        },
        ['dep-1'],
      );
    });

    hooks.cycle(() => {
      useMemoArray(
        [item],
        () => {
          const [value] = useState(0);
          captured.push(value);
          return value;
        },
        ['dep-2'],
      );
    });

    // Same item, deps changed → re-cycle without reset → useState persists.
    expect(captured).toEqual([42, 42]);
  });

  test('shared deps change re-runs the callback for every item', () => {
    const item1 = { id: 1 };
    const item2 = { id: 2 };
    const factory = vi.fn((x: { id: number }) => x.id);
    const { hooks } = createTestHooks();

    hooks.cycle(() => useMemoArray([item1, item2], factory, ['v1']));
    expect(factory).toHaveBeenCalledTimes(2);

    hooks.cycle(() => useMemoArray([item1, item2], factory, ['v1']));
    expect(factory).toHaveBeenCalledTimes(2);

    hooks.cycle(() => useMemoArray([item1, item2], factory, ['v2']));
    expect(factory).toHaveBeenCalledTimes(4);
  });

  test('survives full turnover of all items across cycles', () => {
    const cleanup = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useMemoArray(
        [{ k: 'a' }, { k: 'b' }],
        () => {
          useEffect(() => cleanup, []);
          return 0;
        },
        [],
      );
    });

    hooks.cycle(() => {
      useMemoArray(
        [{ k: 'c' }, { k: 'd' }],
        () => {
          useEffect(() => cleanup, []);
          return 0;
        },
        [],
      );
    });

    // Both positions reset → both prior cleanups fired.
    expect(cleanup).toHaveBeenCalledTimes(2);

    hooks.dispose();
    // Plus the two cleanups from the second cycle's still-active scopes.
    expect(cleanup).toHaveBeenCalledTimes(4);
  });

  test('returns the same array reference when nothing changed', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([a, b], (x) => x, []));
    const r2 = hooks.cycle(() => useMemoArray([a, b], (x) => x, []));

    expect(r2).toBe(r1);
  });

  test('returns a new array reference when an item reference changes', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const bPrime = { id: 'b' };
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([a, b], (x) => x, []));
    const r2 = hooks.cycle(() => useMemoArray([a, bPrime], (x) => x, []));

    expect(r2).not.toBe(r1);
  });

  test('returns a new array reference when length changes', () => {
    const a = { id: 'a' };
    const b = { id: 'b' };
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([a, b], (x) => x, []));
    const r2 = hooks.cycle(() => useMemoArray([a], (x) => x, []));

    expect(r2).not.toBe(r1);
  });

  test('keeps scopes built before a throwing item reachable for disposal', () => {
    // A callback may throw `BlockSuspendSignal` (a compiler waiting on the lazy
    // registry). Items already built must stay tracked, or their effects never
    // clean up and the retry rebuilds them from scratch.
    const setups = vi.fn();
    const cleanups = vi.fn();
    const ran: number[] = [];
    const { hooks } = createTestHooks();
    let failSecond = true;

    const run = () =>
      hooks.cycle(() =>
        useMemoArray(
          [1, 2],
          (item, index) => {
            ran.push(index);
            useEffect(() => {
              setups();
              return cleanups;
            }, []);
            if (index === 1 && failSecond) {
              throw new Error('suspended');
            }
            return item;
          },
          [],
        ),
      );

    expect(run).toThrow('suspended');

    failSecond = false;
    expect(run()).toEqual([1, 2]);

    // Index 0 survived the aborted pass and is reused, not rebuilt.
    expect(ran).toEqual([0, 1, 1]);

    hooks.dispose();
    // Every effect that was set up is torn down — nothing orphaned.
    expect(cleanups.mock.calls.length).toBe(setups.mock.calls.length);
  });

  test('returns a new array reference when shared deps change', () => {
    const a = { id: 'a' };
    const { hooks } = createTestHooks();

    const r1 = hooks.cycle(() => useMemoArray([a], (x) => x, ['v1']));
    const r2 = hooks.cycle(() => useMemoArray([a], (x) => x, ['v2']));

    expect(r2).not.toBe(r1);
  });

  test('preserves child scope identity across cycles for stable items', () => {
    const item = { id: 1 };
    const { hooks } = createTestHooks();
    const refValues: number[] = [];

    // First cycle establishes scope + ref.
    hooks.cycle(() => {
      useMemoArray(
        [item],
        () => {
          const ref = useRef(0);
          ref.current += 1;
          refValues.push(ref.current);
          return ref.current;
        },
        [],
      );
    });

    // Force re-run via shared dep change — scope is preserved, ref persists.
    hooks.cycle(() => {
      useMemoArray(
        [item],
        () => {
          const ref = useRef(0);
          ref.current += 1;
          refValues.push(ref.current);
          return ref.current;
        },
        ['x'],
      );
    });

    expect(refValues).toEqual([1, 2]);
  });
});
