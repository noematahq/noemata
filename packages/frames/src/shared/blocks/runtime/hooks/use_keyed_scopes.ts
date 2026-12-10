import { getCurrentHooks } from './hooks_context.ts';
import { UndeclaredScopeKeyError } from './hooks_errors.ts';
import { ScopePool } from './scope_pool.ts';

/**
 * Child `Hooks` scopes for a caller-declared set of keys.
 *
 * Each key gets its own scope, so hooks used under one key are tracked
 * independently of the others and a key can appear or disappear without
 * shifting anyone's hook order.
 *
 * The live set is the argument, never inferred from which keys were
 * {@link KeyedScopes.run} — see {@link ScopePool.prune} for why. Every caller
 * can enumerate its keys without doing the work, so it does.
 *
 * A key dropped from the set has its scope disposed on that cycle; the rest go
 * with the owning hook slot.
 */
export interface KeyedScopes {
  /**
   * Run `cb` in `key`'s scope.
   *
   * Throws {@link UndeclaredScopeKeyError} for a key outside the declared set:
   * that scope would be dropped again next cycle, so its hooks would reset
   * every render with nothing to show for it.
   */
  run<T>(key: string, cb: () => T): T;
}

/** The occupant every scope here holds — see `run`. */
const KEYED = Symbol('keyed');

interface KeyedScopesState {
  pool: ScopePool<string>;
  /**
   * This cycle's declared keys, re-read by `run` so misuse fails loudly.
   * Refilled in place rather than replaced, so the caller's iterable is not
   * retained — mutating it later must not move this hook's idea of liveness.
   */
  live: Set<string>;
  scopes: KeyedScopes;
}

export function useKeyedScopes(keys: Iterable<string>): KeyedScopes {
  return usePooledScopes('keyed_scopes', keys, false);
}

/**
 * Creates keyed scopes that own their zones. Use these when a caller must
 * track whether work started by one key has settled, such as an action
 * activation. The caller's zone still tracks the child work and receives its
 * invalidations. Dropping a key cancels that scope's pending tasks.
 */
export function useActivationScopes(keys: Iterable<string>): KeyedScopes {
  return usePooledScopes('activation_scopes', keys, true);
}

function usePooledScopes(type: string, keys: Iterable<string>, ownZones: boolean): KeyedScopes {
  const hooks = getCurrentHooks();
  const slot = hooks.getHook<KeyedScopesState>(type);

  if (!slot.state) {
    const pool = new ScopePool<string>(hooks, slot.key, ownZones);
    const state: KeyedScopesState = {
      pool,
      live: new Set<string>(),
      scopes: {
        run(key, cb) {
          if (!state.live.has(key)) {
            throw new UndeclaredScopeKeyError(key, [...state.live]);
          }
          // One occupant for every key: what a key stands for is fixed here, so
          // a scope is never reset, only kept or dropped.
          return pool.acquire(key, KEYED).cycle(cb);
        },
      },
    };
    slot.state = state;
    const cleanup = (): void => pool.dispose();
    slot.cleanup = cleanup;
  }

  const state = slot.state;
  state.live.clear();
  for (const key of keys) {
    state.live.add(key);
  }
  // Unconditional, unlike `useMemoArray`, which skips the scan when the pool
  // cannot be holding a stale key. Its keys only ever append or
  // truncate, so size settles it; an arbitrary key set can swap a key for
  // another without changing size, and the outgoing one has to go now rather
  // than a cycle later.
  state.pool.prune((key) => state.live.has(key));

  return state.scopes;
}

/**
 * One child scope chosen by a discriminant — a conditional hook region (`sort`
 * vs no sort, an expression vs a raw value). Changing the discriminant disposes
 * the branch that was there, which is what lets each branch call whatever hooks
 * it likes.
 *
 * A {@link useKeyedScopes} whose live set is the single key.
 */
export interface BranchScope {
  run<T>(cb: () => T): T;
}

export function useBranchScope(key: string): BranchScope {
  const scopes = useKeyedScopes([key]);
  return { run: (cb) => scopes.run(key, cb) };
}
