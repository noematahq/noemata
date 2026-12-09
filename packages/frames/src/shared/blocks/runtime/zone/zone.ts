import { isPromise } from '@noemata/std/is_promise.ts';

interface ZoneTask {
  /** See {@link ZoneTaskOptions.blocking}. */
  blocking: boolean;
  dispose(): void;
}

export interface ZoneTaskOptions {
  /**
   * A blocking task marks the owning block's output as
   * stale-while-revalidating (a query the block compiled for itself is in
   * flight, or an `extend` entry the block reads is re-executing): adding one
   * invalidates the zone so the engine re-renders the block — which
   * suspends over its stale snapshot while
   * {@link BlockRuntimeZone.hasPendingBlockingTasks} holds — and its
   * completion invalidates again to deliver the fresh render.
   *
   * Non-blocking tasks (the default) still gate settle but neither
   * invalidate on start nor suspend the block; the engine's own
   * suspension wake-up tasks MUST stay non-blocking, or the
   * invalidate-on-add would re-render (and re-suspend) the node in a
   * loop while the wake-up promise is pending.
   */
  blocking?: boolean;
}

/**
 * A Zone is responsible for running and managing async tasks. If a
 * Block wants to perform async work, it needs to go through its zone -
 * which will add the pending task to a queue, and mark the Block as
 * dirty when the task is resolved. The notifications for a Zone can
 * be paused when the Block is rendering. This prevents the Block from
 * unnecessarily scheduling another update. This is a difference with
 * React, where updates are _supposed_ to be asynchronous. Zones are
 * more restrictive here, which requires some discipline from the
 * consumer, which we mostly attempt to manage through Hooks.
 */
export class BlockRuntimeZone {
  private tasks: Set<ZoneTask> = new Set();
  private children: Set<BlockRuntimeZone> = new Set();

  // Depth counter rather than a boolean so nested `Hooks.cycle` calls
  // (e.g. useMemo / useEffect / useKeyedScopes) compose: each `pause` is
  // matched by exactly one `resume`, and notifications stay paused until
  // the outermost pause exits. This is not dependent on hook order.
  private pauseDepth: number = 0;

  private readonly callbacks: { onSettle: () => void; onInvalidate: () => void };

  // Class fields allocate these callbacks in the young generation.
  private readonly onInvalidate = (): void => {
    if (this.pauseDepth === 0) {
      this.callbacks.onInvalidate();
    }
  };

  private readonly onSettle = (): void => {
    if (this.pauseDepth === 0) {
      this.callbacks.onSettle();
    }
  };

  private parent: BlockRuntimeZone | null;

  constructor(options: {
    parent: BlockRuntimeZone | null;
    onSettle: () => void;
    onInvalidate: () => void;
  }) {
    this.parent = options.parent;
    this.callbacks = { onSettle: options.onSettle, onInvalidate: options.onInvalidate };

    if (this.parent) {
      this.parent.register(this);
    }
  }

  invalidate() {
    if (this.pauseDepth > 0) {
      return;
    }
    const settled = this.isSettled();
    this.onInvalidate();
    if (settled) {
      this.onSettle();
    }
  }

  private register(child: BlockRuntimeZone) {
    this.children.add(child);
  }

  private unregister(child: BlockRuntimeZone) {
    this.children.delete(child);
  }

  child(options?: { onInvalidate?: () => void }): BlockRuntimeZone {
    const child = new BlockRuntimeZone({
      parent: this,
      onSettle: this.onSettle,
      onInvalidate: options?.onInvalidate ?? this.onInvalidate,
    });
    return child;
  }

  run<T>(cb: () => T): T;
  run<T>(
    cb: (options: { signal: AbortSignal }) => Promise<T>,
    options?: ZoneTaskOptions,
  ): Promise<T>;
  run(cb: (...args: any[]) => any, options?: ZoneTaskOptions): any {
    const controller = new AbortController();

    let val: any;
    try {
      val = cb({ signal: controller.signal });
    } catch (err) {
      this.invalidate();
      throw err;
    }

    if (!isPromise(val)) {
      this.invalidate();
      return val;
    }

    const task: ZoneTask = {
      blocking: options?.blocking ?? false,
      dispose: () => {
        controller.abort();
        this.tasks.delete(task);
      },
    };

    this.tasks.add(task);

    // A blocking task starting is itself a state change: the block's data
    // is now revalidating, so the engine must re-render (and suspend) it.
    // Paused during a reducer cycle — a first render's own subscriptions
    // suspend via the pending value, not via this invalidation.
    if (task.blocking) {
      this.invalidate();
    }

    return val.finally(() => {
      this.tasks.delete(task);
      this.invalidate();
    });
  }

  /**
   * Whether this zone's own task set holds a pending blocking task — an
   * in-flight query whose result the owning block is waiting on. Does
   * NOT recurse into children: child zones belong to child blocks,
   * which suspend themselves.
   */
  hasPendingBlockingTasks(): boolean {
    for (const task of this.tasks) {
      if (task.blocking) {
        return true;
      }
    }
    return false;
  }

  isSettled(): boolean {
    return this.tasks.size === 0 && Array.from(this.children).every((child) => child.isSettled());
  }

  pauseNotifications() {
    this.pauseDepth++;
  }

  resumeNotifications() {
    if (this.pauseDepth > 0) {
      this.pauseDepth--;
    }
  }

  cancelPendingTasks() {
    this.children.forEach((child) => child.cancelPendingTasks());

    this.tasks.forEach((task) => {
      task.dispose();
    });

    this.tasks.clear();
  }

  dispose() {
    this.children.forEach((child) => {
      child.dispose();
    });
    this.children.clear();

    this.cancelPendingTasks();

    if (this.parent) {
      this.parent.unregister(this);
    }
  }

  async waitForAllSettled() {
    const maxIterations = 10_000;
    let remaining = maxIterations;
    while (!this.isSettled()) {
      remaining--;
      if (remaining <= 0) {
        throw new Error(`Zone did not settle within ${maxIterations} iterations`);
      }
      await new Promise<void>((resolve) => {
        queueMicrotask(resolve);
      });
    }
  }
}
