import { describe, expect, test, vi } from 'vitest';
import { BlockSuspendSignal } from '../engine_errors.ts';
import { createTestHooks } from './hooks_test_utils.ts';
import { getCurrentHooks } from './hooks_context.ts';
import type { Hooks, HookSlot } from './hooks.ts';
import { ExpressionBridge } from './expression_bridge.ts';
import {
  HookCountMismatchError,
  HookCycleReentryError,
  HookTypeMismatchError,
  HooksNotActiveError,
} from './hooks_errors.ts';
import { useState } from './use_state.ts';
import { useRef } from './use_ref.ts';
import { useEffect } from './use_effect.ts';

describe('Hooks class', () => {
  test('cycle runs callback and returns value', () => {
    const { hooks } = createTestHooks();
    const result = hooks.cycle(() => 42);
    expect(result).toBe(42);
  });

  test('hooks called outside cycle throws HooksNotActiveError', () => {
    expect(() => useState(0)).toThrow(HooksNotActiveError);
  });

  test('hook count mismatch throws HookCountMismatchError', () => {
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useRef(0);
      useRef(0);
    });

    expect(() => {
      hooks.cycle(() => {
        useRef(0);
      });
    }).toThrow(HookCountMismatchError);
  });

  test('hook type mismatch throws HookTypeMismatchError', () => {
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useRef(0);
    });

    expect(() => {
      hooks.cycle(() => {
        useState(0);
      });
    }).toThrow(HookTypeMismatchError);
  });

  test('dispose cleans up all hook effects', () => {
    const destroy = vi.fn();
    const { hooks } = createTestHooks();

    hooks.cycle(() => {
      useEffect(() => destroy, []);
    });

    hooks.dispose();
    expect(destroy).toHaveBeenCalledOnce();
  });

  test('dispose releases what each slot held', () => {
    const { hooks } = createTestHooks();
    const slot = hooks.cycle(() => {
      const created = getCurrentHooks().getHook<object>('held');
      created.state = {};
      created.deps = [];
      created.cleanup = () => {};
      return created;
    });

    hooks.dispose();

    const { state, deps, cleanup, child } = slot;
    expect({ state, deps, cleanup, child }).toEqual({
      state: undefined,
      deps: undefined,
      cleanup: undefined,
      child: undefined,
    });
  });

  test('suspension does not seal hook count — next cycle can use more hooks', () => {
    const { hooks } = createTestHooks();

    // Cycle 1: two hooks, then suspend.
    expect(() => {
      hooks.cycle(() => {
        useRef(0);
        useRef(0);
        throw new BlockSuspendSignal();
      });
    }).toThrow(BlockSuspendSignal);

    // Cycle 2: three hooks — runs past the old suspension point.
    // This must NOT throw HookCountMismatchError.
    hooks.cycle(() => {
      useRef(0);
      useRef(0);
      useRef(0);
    });
  });

  test('hooks registered before suspension persist across cycles', () => {
    const destroy = vi.fn();
    const { hooks } = createTestHooks();

    // Cycle 1: register an effect, then suspend.
    expect(() => {
      hooks.cycle(() => {
        useEffect(() => destroy, []);
        throw new BlockSuspendSignal();
      });
    }).toThrow(BlockSuspendSignal);

    expect(destroy).not.toHaveBeenCalled();

    // Cycle 2: full run — the effect slot persists.
    hooks.cycle(() => {
      useEffect(() => destroy, []);
    });

    expect(destroy).not.toHaveBeenCalled();

    hooks.dispose();
    expect(destroy).toHaveBeenCalledOnce();
  });

  test('after a full cycle post-suspension, hook count is sealed normally', () => {
    const { hooks } = createTestHooks();

    // Cycle 1: suspend after one hook.
    expect(() => {
      hooks.cycle(() => {
        useRef(0);
        throw new BlockSuspendSignal();
      });
    }).toThrow(BlockSuspendSignal);

    // Cycle 2: full run with two hooks — seals count at 2.
    hooks.cycle(() => {
      useRef(0);
      useRef(0);
    });

    // Cycle 3: one hook — should throw HookCountMismatchError.
    expect(() => {
      hooks.cycle(() => {
        useRef(0);
      });
    }).toThrow(HookCountMismatchError);
  });
  test('a cycle started inside its own cycle throws HookCycleReentryError', () => {
    const { hooks } = createTestHooks();

    expect(() => hooks.cycle(() => hooks.cycle(() => 1))).toThrow(HookCycleReentryError);
  });

  describe('cycleChild', () => {
    /** Runs `cb` in the first hook slot's child scope. */
    function cycleFirstSlot(hooks: ReturnType<typeof createTestHooks>['hooks'], cb: () => unknown) {
      return hooks.cycle(() => {
        const slot = getCurrentHooks().getHook('child');
        return { slot, value: hooks.cycleChild(slot, cb) };
      });
    }

    test('creates no child scope for a callback that calls no hooks', () => {
      const { hooks } = createTestHooks();

      const { slot, value } = cycleFirstSlot(hooks, () => 42);

      expect(value).toBe(42);
      expect(slot.child).toBeUndefined();
    });

    test('creates the child scope on the first hook the callback calls', () => {
      const { hooks } = createTestHooks();

      const { slot, value } = cycleFirstSlot(hooks, () => {
        useRef(0);
        return getCurrentHooks();
      });

      expect(value).toBe(slot.child);
      expect(slot.child?.id).toBe('$test/$0');
    });

    test('keeps child hook state across runs', () => {
      const { hooks } = createTestHooks();

      cycleFirstSlot(hooks, () => {
        useRef(0).current = 7;
      });
      const { value } = cycleFirstSlot(hooks, () => useRef(0).current);

      expect(value).toBe(7);
    });

    test('a callback that later calls a hook after a run without hooks throws HookCountMismatchError', () => {
      const { hooks } = createTestHooks();

      cycleFirstSlot(hooks, () => getCurrentHooks().zone);
      cycleFirstSlot(hooks, () => getCurrentHooks().zone);

      expect(() => cycleFirstSlot(hooks, () => useRef(0))).toThrow(HookCountMismatchError);
    });

    test('a callback that throws keeps the hooks it registered for the retry', () => {
      const destroy = vi.fn();
      const { hooks } = createTestHooks();

      expect(() =>
        cycleFirstSlot(hooks, () => {
          useEffect(() => destroy, []);
          throw new BlockSuspendSignal();
        }),
      ).toThrow(BlockSuspendSignal);
      cycleFirstSlot(hooks, () => {
        useEffect(() => destroy, []);
      });

      expect(destroy).not.toHaveBeenCalled();
      hooks.dispose();
      expect(destroy).toHaveBeenCalledOnce();
    });

    test('a cycle of another scope inside the callback leaves the child pending', () => {
      const { hooks } = createTestHooks();
      const { hooks: other } = createTestHooks();
      let slot: HookSlot | undefined;

      hooks.cycle(() => {
        slot = getCurrentHooks().getHook('child');
        hooks.cycleChild(slot, () => {
          other.cycle(() => useRef(0));
          expect(slot?.child).toBeUndefined();
          useRef(0);
        });
      });

      expect(slot?.child?.id).toBe('$test/$0');
    });
  });

  describe('expressionBridge', () => {
    /** Returns a bridge factory whose bridges record their disposals in `disposed`. */
    function bridges() {
      const disposed: number[] = [];
      let created = 0;
      const create = (owner: Hooks) => {
        const bridge = new ExpressionBridge(owner);
        const index = created++;
        vi.spyOn(bridge, 'dispose').mockImplementation(() => disposed.push(index));
        return bridge;
      };
      return { create, disposed };
    }

    test('keeps one bridge per key', () => {
      const { hooks } = createTestHooks();
      const { create, disposed } = bridges();

      const first = hooks.expressionBridge('a', create);
      const second = hooks.expressionBridge('a', create);
      const other = hooks.expressionBridge('b', create);

      expect({ same: first === second, distinct: other !== first, disposed }).toEqual({
        same: true,
        distinct: true,
        disposed: [],
      });
      hooks.dispose();
      expect(disposed).toEqual([0, 1]);
    });

    test('bridges go on reset as well as dispose', () => {
      const { hooks } = createTestHooks();
      const { create, disposed } = bridges();

      hooks.expressionBridge('a', create);
      hooks.reset();

      expect(disposed).toEqual([0]);
    });
  });
});
