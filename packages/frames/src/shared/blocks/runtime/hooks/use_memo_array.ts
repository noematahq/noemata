import { depsEqual } from './deps_equal.ts';
import { getCurrentHooks } from './hooks_context.ts';
import type { HookSlot, Hooks } from './hooks.ts';
import { ScopePool } from './scope_pool.ts';

interface MemoArrayEntry<TItem, TValue> {
  item: TItem;
  value: TValue;
}

interface MemoArrayHookState<TItem, TValue> {
  entries: MemoArrayEntry<TItem, TValue>[];
  /**
   * Child scopes by position, owned independently of the memo cache — see
   * {@link ScopePool}. Keyed by index, so no string keys are allocated.
   */
  scopes: ScopePool<number>;
  out: TValue[];
  deps: unknown[];
}

/**
 * Creates the state of a `useMemoArray` slot and registers its disposal on the
 * slot. Kept outside the hook so the cleanup closure retains only the state,
 * not the first cycle's items.
 */
function createMemoArrayState<TItem, TValue>(
  hooks: Hooks,
  slot: HookSlot<MemoArrayHookState<TItem, TValue>>,
  deps: unknown[],
): MemoArrayHookState<TItem, TValue> {
  const state: MemoArrayHookState<TItem, TValue> = {
    entries: [],
    scopes: new ScopePool<number>(hooks, slot.key, false),
    out: [],
    deps,
  };
  slot.state = state;
  const cleanup = (): void => {
    state.scopes.dispose();
    state.entries = [];
  };
  slot.cleanup = cleanup;
  return state;
}

/**
 * Memoizes a computed value per item in an array. The callback
 * re-runs for an item when either the item at that position has
 * changed (`===` comparison) or the shared `deps` have changed
 * (shallow comparison).
 *
 * Each item's callback runs in its own child `Hooks` scope keyed by
 * position, so nested hooks are tracked independently per item. When
 * the item at a position changes identity, the existing child scope
 * is reset so the new item initializes from scratch — this keeps the
 * call safe when the new item's hook structure differs. Shared-deps
 * changes do not reset the scope, preserving nested hook state (e.g.
 * `useRef`) across the re-run.
 *
 * Scopes for items that drop off the end of the array are disposed.
 * All remaining scopes are disposed when the parent hook is torn down.
 *
 * The returned array keeps a stable identity across cycles when
 * neither the length nor any per-item value (by reference) changed.
 * This lets downstream `useMemo([result])` consumers avoid re-running
 * — and resubscribing — when nothing semantic has changed.
 */
export function useMemoArray<TItem, TValue>(
  items: readonly TItem[],
  cb: (item: TItem, index: number) => TValue,
  deps: unknown[],
): TValue[] {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<MemoArrayHookState<TItem, TValue>>('memo_array');

  const state = slot.state ?? createMemoArrayState(hooks, slot, deps);
  const previous = state.entries;
  const depsChanged = !depsEqual(state.deps, deps);
  const next: MemoArrayEntry<TItem, TValue>[] = new Array(items.length);
  // Published before any callback runs, and filled in place: a callback that
  // throws (a `compile()` call hitting `BlockSuspendSignal`) leaves the entries
  // completed so far cached, so the retry resumes instead of recomputing them.
  state.entries = next;
  let changed = depsChanged || previous.length !== items.length;

  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const existing = previous[i];
    const itemUnchanged = existing !== undefined && existing.item === item;

    if (existing && itemUnchanged && !depsChanged) {
      next[i] = existing;
      continue;
    }

    changed = true;

    const childHooks = state.scopes.acquire(i, item);
    const value = childHooks.cycle(() => cb(item, i));
    next[i] = { item, value };
  }

  // Scanning only when the pool outgrew the array keeps the steady state free:
  // every live index holds a scope, so nothing can be stale otherwise.
  const pruned =
    state.scopes.size > items.length && state.scopes.prune((index) => index < items.length);
  changed = changed || pruned;

  state.deps = deps;

  if (!changed) {
    return state.out;
  }

  state.out = next.map((entry) => entry.value);
  return state.out;
}
