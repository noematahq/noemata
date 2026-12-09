import { RecordingContext } from './recording_context.ts';
import type { ContextKeyLike } from './context_key.ts';
import type { EntryRevalidation, RevalidationDependent } from './entry_revalidation.ts';
import type { ReadableContext } from './readable_context.ts';

/**
 * Records which context keys a block node has read. One ledger per
 * `BlockNodeInstance`, shared by every {@link RecordingContext} handed to
 * that node's hooks and expression instances, so a read is attributed to
 * the node that performed it regardless of *when* it happens — during the
 * reducer cycle, at expression compile, or inside a lazy subscription that
 * only fires after the cycle completed.
 *
 * A read attaches the ledger's dependent to the entry that owns the key.
 * Node ledgers attach their zone. An `extend` sub-ledger attaches its entry's
 * revalidation state, so executions reach readers of derived entries. These
 * attachments stay in the sub-ledger: a declaring block does not depend on a
 * sibling read by one of its entries.
 *
 * The ledger is append-only for the lifetime of the node instance: a key
 * the node stopped reading after a props change lingers until the node is
 * disposed. Consumers treat it as an over-approximation of the node's
 * current dependencies.
 *
 * Unsubscribes are deliberately not tracked. A teardown does not mean the
 * dependency is gone: shared sources drop to refcount zero transiently
 * between render cycles (`abortableShareReplay`), and `switchAll` swaps
 * unsubscribe one inner source while the key is still very much read —
 * removing keys on those events would *under*-approximate, and a consumer
 * acting on a missing dependency (e.g. a copy that fails to materialize a
 * real crossing edge) breaks outright, while an extra lingering key is
 * merely redundant. Tracking true liveness would need per-key subscription
 * refcounts with cycle-aware settling (or render-cycle-stamped entries) —
 * worth building only if the over-approximation starts to bite.
 */
export class ContextReadLedger {
  private readonly recorded = new Set<ContextKeyLike>();
  private readonly parent?: ContextReadLedger;
  private readonly dependent: RevalidationDependent | null;
  /** The entries that hold the dependent; one key read through several scopes may resolve to several. */
  private readonly attached = new Set<EntryRevalidation>();
  private entries?: Map<string, ContextReadLedger>;
  private wrappers?: WeakMap<ReadableContext, RecordingContext>;

  constructor(options?: { parent?: ContextReadLedger; dependent?: RevalidationDependent }) {
    this.parent = options?.parent;
    this.dependent = options?.dependent ?? null;
  }

  /**
   * Records a read of `key` and attaches the dependent to the entry `context`
   * resolves `key` to. A key an overlay serves, or one no `extend` declared,
   * has no entry.
   */
  read(context: ReadableContext, key: ContextKeyLike): void {
    this.record(key);
    if (this.dependent === null) {
      return;
    }
    const revalidation = context.resolveOwner(key)?.peekRevalidation(key);
    if (!revalidation || this.attached.has(revalidation)) {
      return;
    }
    revalidation.attach(this.dependent);
    this.attached.add(revalidation);
  }

  record(key: ContextKeyLike): void {
    this.recorded.add(key);
    this.parent?.record(key);
  }

  keys(): ReadonlySet<ContextKeyLike> {
    return this.recorded;
  }

  /**
   * The recording view of `context` under this ledger — reads through it are
   * attributed here. Memoized per wrapped context so repeated wraps (e.g. one
   * per compile call) return the same instance. `compile()` replaces an
   * instance when its compile context changes, so a stable wrapper prevents
   * replacement on every cycle. The cache lives on the ledger, shares the
   * node's lifetime, and needs no global state.
   */
  recording(context: ReadableContext): RecordingContext {
    const target = context instanceof RecordingContext ? context.inner : context;
    this.wrappers ??= new WeakMap();
    let wrapped = this.wrappers.get(target);
    if (!wrapped) {
      wrapped = new RecordingContext(target, this);
      this.wrappers.set(target, wrapped);
    }
    return wrapped;
  }

  /**
   * Returns the sub-ledger for one `extend` entry, creating it on first use.
   * Reads propagate to the parent ledger and remain available by entry name
   * for capture to resolve an expression's dependencies.
   */
  entry(name: string, dependent?: RevalidationDependent): ContextReadLedger {
    this.entries ??= new Map();
    let entry = this.entries.get(name);
    // A key removed from `extend` and declared again gets fresh revalidation
    // state, so the sub-ledger that stood for the old one is replaced.
    if (entry && entry.dependent !== (dependent ?? null)) {
      entry.dispose();
      entry = undefined;
    }
    if (!entry) {
      entry = new ContextReadLedger({ parent: this, dependent });
      this.entries.set(name, entry);
    }
    return entry;
  }

  /** The named sub-ledger, without creating one — the capture-side accessor. */
  getEntry(name: string): ContextReadLedger | undefined {
    return this.entries?.get(name);
  }

  /** Detaches the dependent from every entry it was attached to, sub-ledgers included. */
  dispose(): void {
    if (this.dependent !== null) {
      for (const revalidation of this.attached) {
        revalidation.detach(this.dependent);
      }
    }
    this.attached.clear();
    for (const entry of this.entries?.values() ?? []) {
      entry.dispose();
    }
  }
}
