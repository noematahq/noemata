import type { BlockRuntimeZone } from '../zone/zone.ts';
import type { ReadableContext } from '../context/readable_context.ts';
import type { ExpressionEnvironment } from '../expressions/expression_environment.ts';
import type { ExpressionInstanceClass } from '../expressions/expression_instance.ts';
import { UpdateBatch } from '../expressions/update_batch.ts';
import type { Registry } from '../registry.ts';
import { getCurrentHooksOrNull, setCurrentHooks } from './hooks_context.ts';
import type { ExpressionBridge } from './expression_bridge.ts';
import type { CompileFn } from './use_compiler.ts';
import {
  HookCountMismatchError,
  HookTypeMismatchError,
  HookCycleReentryError,
} from './hooks_errors.ts';

export interface HookSlot<TState = unknown> {
  /** Position in the owning scope's hook order; also names its child scopes. */
  readonly key: number;
  /** Hook kind, checked across cycles so a slot cannot change what it holds. */
  readonly type: string;
  state: TState | undefined;
  /**
   * The dependencies `state` was last computed from (`useMemo`, `useEffect`),
   * or `undefined` before a computation has completed.
   */
  deps: readonly unknown[] | undefined;
  /** Runs when the slot is disposed, before its child scope is disposed. */
  cleanup: (() => void) | undefined;
  /** The scope {@link Hooks.cycleChild} runs this slot's callbacks in, once one has called a hook. */
  child: Hooks | undefined;
  /**
   * Whether a {@link Hooks.cycleChild} callback completed before this slot had
   * a child scope. A child created later then expects zero hooks, as one
   * created for that run would.
   */
  hookless: boolean;
}

/**
 * Manages cursor-tracked hooks for a single node.
 *
 * During a `cycle(cb)` call, hooks are activated and each `getHook()`
 * call advances the cursor. The first cycle is the initializing cycle
 * — it establishes the hook count. Subsequent cycles must call the
 * exact same number of hooks in the same order, or a
 * `HookCountMismatchError` is thrown.
 *
 * Zone notifications are paused during the cycle to prevent recursive
 * invalidation while the node is resolving.
 *
 * `cycle()` is not transactional: a callback that throws (typically a
 * `BlockSuspendSignal`) may already have registered effects, and `abort()` only
 * rewinds the cursor. A hook owning child `Hooks` therefore has to register
 * them at creation — use {@link Hooks.cycleChild} for one child per slot,
 * or `ScopePool` (`scope_pool.ts`) for several.
 */
export class Hooks {
  private readonly _id: string;
  private readonly _zone: BlockRuntimeZone;
  /** Whether this scope owns `_zone` and disposes it on teardown. */
  private readonly ownsZone: boolean;
  private readonly _context: ReadableContext;

  private hookIndex: number = 0;
  private initializing: boolean = true;
  private running: boolean = false;
  /** Slot whose callback is running before its child scope exists. */
  private pendingSlot: HookSlot | null = null;
  private implicitHookCount: number = 0;
  /** The declared node id set by {@link useDeclaredId} this cycle, if any. */
  private _declaredId: string | undefined = undefined;
  /** Positional counter for unkeyed `compile()` calls; see {@link nextAutoCompileIndex}. */
  private autoCompileIndex: number = 0;

  /** Indexed by slot key. */
  private readonly slots: HookSlot[] = [];

  /**
   * The expression bridges of `compile()` calls in this scope, by compile key.
   * Owned by the scope rather
   * than by one of its slots, so an expression lives as long as the region
   * that compiled it. Created on first use, because most scopes never compile.
   */
  private bridges: Map<string, ExpressionBridge> | undefined;

  /**
   * The expression registry of {@link context}, once this scope or the scope
   * that created it has read it. Child scopes share their parent's context, so
   * they receive the registry the parent read.
   */
  private registry: Registry<ExpressionInstanceClass> | undefined;

  /** The function `useCompiler` returns in this scope, created by its first call. */
  private compileFunction: CompileFn | undefined = undefined;

  /** The expression environment of this scope, created by its first {@link expressionEnvironment} call. */
  private environment: ExpressionEnvironment | undefined = undefined;

  /**
   * The update batch of the expressions compiled in this scope and its child
   * scopes. Child scopes receive their parent's; the engine passes its own to
   * the root scope of each block.
   */
  readonly batch: UpdateBatch;

  constructor(options: {
    id: string;
    zone: BlockRuntimeZone;
    context: ReadableContext;
    registry?: Registry<ExpressionInstanceClass>;
    /** The batch to share; a scope without one creates its own. */
    batch?: UpdateBatch;
    /** Whether this scope disposes `zone` with itself. */
    ownsZone?: boolean;
  }) {
    this._id = options.id;
    this._zone = options.zone;
    this.ownsZone = options.ownsZone ?? false;
    this._context = options.context;
    this.registry = options.registry;
    this.batch = options.batch ?? new UpdateBatch();
  }

  get id(): string {
    return this._id;
  }

  get zone(): BlockRuntimeZone {
    return this._zone;
  }

  get context(): ReadableContext {
    return this._context;
  }

  /** The declared node id recorded via {@link useDeclaredId} during the last cycle. */
  get declaredId(): string | undefined {
    return this._declaredId;
  }

  /** Record the declared node id for this cycle (called by {@link useDeclaredId}). */
  declareId(id: string | undefined): void {
    this._declaredId = id;
  }

  /**
   * Run a callback with this Hooks instance active. Zone notifications
   * are paused during the cycle. After the callback, unused hooks are
   * cleaned up.
   */
  cycle<T>(cb: () => T): T {
    // Reset the declared id each cycle; the reducer re-declares it (or not).
    this._declaredId = undefined;
    this.autoCompileIndex = 0;
    this._zone.pauseNotifications();
    try {
      return this.run(cb);
    } finally {
      this._zone.resumeNotifications();
    }
  }

  /**
   * Get the hook slot at the current cursor position. Advances the
   * cursor. On first call, creates the slot. On subsequent calls,
   * verifies the type matches.
   */
  getHook<TState = unknown>(type: string): HookSlot<TState> {
    const key = this.hookIndex;
    this.hookIndex++;

    // Keys are handed out in order from zero each cycle and `complete()` drops
    // slots past the last one used, so a missing slot is always the next one.
    const existing = this.slots[key] as HookSlot<TState> | undefined;

    if (existing) {
      if (existing.type !== type) {
        throw new HookTypeMismatchError(this._id, key, existing.type, type);
      }
      return existing;
    }

    if (!this.initializing) {
      throw new HookCountMismatchError(this._id, type, this.implicitHookCount, key);
    }

    const slot: HookSlot<TState> = {
      key,
      type,
      state: undefined,
      deps: undefined,
      cleanup: undefined,
      child: undefined,
      hookless: false,
    };
    this.slots.push(slot);
    return slot;
  }

  /**
   * Runs `cb` in the child scope owned by `slot`. The first `getCurrentHooks()`
   * call in `cb` creates that scope. A callback that calls no hooks creates no
   * scope. Disposing the slot also disposes its child scope.
   */
  cycleChild<T>(slot: HookSlot, cb: () => T): T {
    // A local, so `slot.child` stays unnarrowed: `cb` can create the child.
    const existing = slot.child;
    if (existing) {
      return existing.cycle(cb);
    }
    const previous = getCurrentHooksOrNull();
    this.pendingSlot = slot;
    this._zone.pauseNotifications();
    try {
      const value = cb();
      if (slot.child) {
        slot.child.complete();
      } else {
        slot.hookless = true;
      }
      return value;
    } catch (err) {
      slot.child?.abort();
      throw err;
    } finally {
      this.pendingSlot = null;
      setCurrentHooks(previous);
      this._zone.resumeNotifications();
    }
  }

  /**
   * Returns this scope unless a `cycleChild` callback is waiting for its child
   * scope. In that case, creates the child and makes it current for the callback.
   */
  activeScope(): Hooks {
    const slot = this.pendingSlot;
    if (slot === null) {
      return this;
    }
    this.pendingSlot = null;
    const child = this.childScope(`$${slot.key}`, false);
    child.initializing = !slot.hookless;
    child.running = true;
    slot.child = child;
    setCurrentHooks(child);
    return child;
  }

  /**
   * The next positional key for a `compile()` call that was given no key.
   *
   * Per scope, and reset by {@link cycle}, so the count follows the same rule
   * hooks do: the same calls in the same order each time this scope runs. A
   * memoized compile lives in its own scope and so has its own sequence — it
   * cannot collide with an unmemoized one beside it.
   */
  nextAutoCompileIndex(): number {
    return this.autoCompileIndex++;
  }

  /**
   * Returns this scope's compile function. The first call reads the expression
   * registry with `read`, unless the scope received one from its parent, and
   * creates the function with `create`.
   */
  compiler(
    read: (context: ReadableContext) => Registry<ExpressionInstanceClass>,
    create: (hooks: Hooks, registry: Registry<ExpressionInstanceClass>) => CompileFn,
  ): CompileFn {
    this.compileFunction ??= create(this, this.expressionRegistry(read));
    return this.compileFunction;
  }

  /**
   * Returns the expression registry of this scope. The first call reads it
   * with `read`, unless the scope received one from its parent.
   */
  expressionRegistry(
    read: (context: ReadableContext) => Registry<ExpressionInstanceClass>,
  ): Registry<ExpressionInstanceClass> {
    this.registry ??= read(this._context);
    return this.registry;
  }

  /**
   * Returns the environment that expression instances created in this scope
   * read {@link context} through. The first call creates it with `create`.
   */
  expressionEnvironment(create: (hooks: Hooks) => ExpressionEnvironment): ExpressionEnvironment {
    this.environment ??= create(this);
    return this.environment;
  }

  /**
   * Returns the expression bridge of compile key `key`, created with `create`
   * on first use. Goes with this scope, on {@link reset} as well as
   * {@link dispose}.
   */
  expressionBridge(key: string, create: (hooks: Hooks) => ExpressionBridge): ExpressionBridge {
    this.bridges ??= new Map();
    let bridge = this.bridges.get(key);
    if (bridge === undefined) {
      bridge = create(this);
      this.bridges.set(key, bridge);
    }
    return bridge;
  }

  /**
   * Creates a child scope with this scope's context and an ID ending in
   * `suffix`.
   *
   * The child shares this scope's zone unless `ownZone` is true. An owned
   * child zone settles when its own work settles; the parent zone still tracks
   * that work and receives its invalidations.
   */
  childScope(suffix: string, ownZone: boolean): Hooks {
    return new Hooks({
      id: `${this._id}/${suffix}`,
      zone: ownZone ? this._zone.child() : this._zone,
      context: this._context,
      registry: this.registry,
      batch: this.batch,
      ownsZone: ownZone,
    });
  }

  dispose(): void {
    this.disposeState();
    if (this.ownsZone) {
      this._zone.dispose();
    }
  }

  /** Disposes every slot and expression bridge, keeping the zone. */
  private disposeState(): void {
    for (let key = 0; key < this.slots.length; key++) {
      this.disposeSlot(this.slots[key]);
    }
    this.slots.length = 0;
    if (this.bridges !== undefined) {
      for (const bridge of this.bridges.values()) {
        bridge.dispose();
      }
      this.bridges.clear();
    }
  }

  /**
   * Run all effect cleanups and reset hook state so the next `cycle()`
   * re-initializes from scratch. Used by the engine when a node errors:
   * surviving useEffect subscriptions would otherwise keep invalidating
   * the zone after the reducer has bailed out.
   *
   * Hook state (useState, useMemo) is wiped — on retry, the reducer
   * starts as if it were running for the first time.
   */
  reset(): void {
    this.disposeState();
    if (this.ownsZone) {
      this._zone.cancelPendingTasks();
    }
    this.hookIndex = 0;
    this.implicitHookCount = 0;
    this.initializing = true;
  }

  private run<T>(cb: () => T): T {
    if (this.running) {
      throw new HookCycleReentryError(this._id);
    }
    const previous = getCurrentHooksOrNull();
    setCurrentHooks(this);
    this.running = true;
    try {
      const val = cb();
      this.complete();
      return val;
    } catch (err) {
      this.abort();
      throw err;
    } finally {
      setCurrentHooks(previous);
    }
  }

  /**
   * Ends a cycle whose callback returned. When the count check throws, the
   * caller also calls {@link abort}.
   */
  private complete(): void {
    this.running = false;
    const used = this.hookIndex;
    this.hookIndex = 0;

    // Slots past the last one used are only possible after a cycle that threw
    // part-way, or in a cycle that is about to fail the count check below.
    for (let key = used; key < this.slots.length; key++) {
      this.disposeSlot(this.slots[key]);
    }
    this.slots.length = used;

    if (!this.initializing && used !== this.implicitHookCount) {
      throw new HookCountMismatchError(this._id, 'cycle', this.implicitHookCount, used);
    }

    this.implicitHookCount = used;
    this.initializing = false;
  }

  /** Ends a cycle that threw. */
  private abort(): void {
    this.running = false;
    this.hookIndex = 0;
  }

  /**
   * Runs the slot's cleanup and disposes its child scope, then clears the
   * slot's references to state, dependencies, cleanup, and child scope.
   */
  private disposeSlot(slot: HookSlot): void {
    slot.cleanup?.();
    slot.child?.dispose();
    slot.state = undefined;
    slot.deps = undefined;
    slot.cleanup = undefined;
    slot.child = undefined;
  }
}
