// Type-only, and deliberately so: this module never constructs a `Hooks`, it
// asks the parent for a child. That keeps the import erased at runtime, so
// `hooks.ts` can depend on this pool without the two forming a cycle.
import type { Hooks } from './hooks.ts';

/**
 * A pool of child {@link Hooks} scopes keyed by `K`, owned for the lifetime of
 * the hook slot that holds it.
 *
 * Ownership lives here rather than alongside whatever value a caller memoizes,
 * because `Hooks.cycle()` is not transactional: a callback can register effects
 * and then throw (a `compile()` call hitting `BlockSuspendSignal` on the lazy
 * expression registry), producing a scope with no cached value. Registering at
 * creation — before the scope is ever cycled — is what keeps that scope
 * disposable, and reusable by the retry rather than rebuilt.
 *
 * `K` is generic so a positional caller can key by index without paying for
 * string keys.
 */
export class ScopePool<K> {
  private readonly scopes = new Map<K, { hooks: Hooks; occupant: unknown }>();
  /** The scope these children hang off — supplies id, zone and context. */
  private readonly parent: Hooks;
  /** Distinguishes this pool's children from any sibling pool's, in their ids. */
  private readonly label: string;
  /** Whether each child scope owns its zone; see {@link Hooks.childScope}. */
  private readonly ownZones: boolean;

  constructor(parent: Hooks, label: string | number, ownZones: boolean) {
    this.parent = parent;
    this.label = String(label);
    this.ownZones = ownZones;
  }

  /**
   * The scope for `key`, created and registered on first use.
   *
   * `occupant` is whatever the scope is being used for, such as the item at an
   * index. A key returning with a different one
   * starts the scope from scratch, since the new occupant's hook layout may
   * differ; returning with the same one resumes over the hooks already
   * registered, which is what lets a retry after a throw pick up where it left
   * off. Tracking it here rather than at the call site is what keeps that rule
   * in one place instead of one copy per caller.
   */
  acquire(key: K, occupant: unknown): Hooks {
    const existing = this.scopes.get(key);
    if (existing) {
      if (!Object.is(existing.occupant, occupant)) {
        existing.hooks.reset();
        existing.occupant = occupant;
      }
      return existing.hooks;
    }

    const created = this.parent.childScope(`$${this.label}[${String(key)}]`, this.ownZones);
    this.scopes.set(key, { hooks: created, occupant });
    return created;
  }

  /** How many scopes the pool currently holds. */
  get size(): number {
    return this.scopes.size;
  }

  /**
   * Dispose and drop every scope whose key is no longer live. Returns whether
   * any were dropped, which callers fold into their own change tracking.
   *
   * Liveness is the owner's to state, never inferred from which keys were
   * {@link acquire}d this cycle: an owner that memoizes skips the acquire for a
   * key that is still very much live, and disposing on that signal tears down
   * hook state — and any child `Context` — under values it is still handing out.
   *
   * Every live key holds a scope (they are registered on acquire and only
   * dropped here), so a caller with more live keys than {@link size} has
   * nothing to prune and can skip the scan.
   */
  prune(isLive: (key: K) => boolean): boolean {
    let pruned = false;
    for (const [key, scope] of this.scopes) {
      if (!isLive(key)) {
        scope.hooks.dispose();
        this.scopes.delete(key);
        pruned = true;
      }
    }
    return pruned;
  }

  /** Dispose every scope. Called when the owning hook slot is torn down. */
  dispose(): void {
    for (const scope of this.scopes.values()) {
      scope.hooks.dispose();
    }
    this.scopes.clear();
  }
}
