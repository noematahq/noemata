import { NodeHostDisposedError } from './node_host_errors.ts';

let collectedWithoutDisposal = 0;

/** Counts each host that owned a value and is garbage collected before `Symbol.dispose` unregistered it. */
const undisposedHosts = new FinalizationRegistry<undefined>(() => {
  collectedWithoutDisposal += 1;
});

/**
 * The number of node hosts of this process that owned a value and were
 * garbage collected without disposal. The count is 0 while every owner
 * disposes its hosts.
 */
export function undisposedNodeHostCount(): number {
  return collectedWithoutDisposal;
}

/**
 * A node that a node host owns. The host disposes the node, and a read of a
 * kept value of a disposed node throws {@link NodeHostDisposedError}.
 */
export interface HostedNode extends Disposable {
  /** The node host that owns the node. */
  readonly host: NodeHost;
  /** Whether the node was disposed. */
  readonly disposed: boolean;
}

/**
 * An object that owns nodes and caches and releases them on disposal.
 *
 * The code that creates a node host disposes it, before it disposes the host
 * whose nodes the node host reads. A host whose lifetime is one scope is
 * declared with `using`. A host that outlives a scope is disposed by the
 * object that created it. A host holds no reference to the hosts that read
 * its nodes. A host that owns a value and is garbage collected without
 * disposal is counted ({@link undisposedNodeHostCount}). A host that never
 * owned a value has nothing to release and is not counted, so a host that a
 * discarded React render created needs no disposal.
 *
 * A subclass releases what it holds in {@link release}. It holds a value with
 * a shorter lifetime than its own, such as a cache entry, in a field, and
 * disposes that value when the entry leaves and in {@link release}. It calls
 * {@link owning} before it holds its first value in a field. It hands a value
 * that lives as long as the host to {@link adopt}.
 */
export abstract class NodeHost implements Disposable {
  #disposed = false;
  /** Whether the host owns a value, so that its collection without disposal is counted. */
  #owning = false;
  /**
   * The adopted values in the order of their adoption. An array, because a
   * host also runs in browsers that have no `DisposableStack`.
   */
  readonly #owned: Disposable[] = [];

  /** Whether {@link Symbol.dispose} was called. */
  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Makes this host the owner of `owned` for the rest of the host's lifetime
   * and returns `owned`. Disposing the host disposes its adopted values, the
   * latest first, before {@link release} runs.
   * @throws {NodeHostDisposedError} when this host is disposed.
   */
  adopt<T extends Disposable>(owned: T): T {
    this.owning();
    this.#owned.push(owned);
    return owned;
  }

  /**
   * Records that the host owns a value that its disposal releases. A subclass
   * calls it before it holds its first value in a field: a cache entry, an
   * instance node or a subscription. Later calls do nothing.
   * @throws {NodeHostDisposedError} when this host is disposed.
   */
  protected owning(): void {
    this.assertLive();
    if (!this.#owning) {
      this.#owning = true;
      undisposedHosts.register(this, undefined, this);
    }
  }

  /** @throws {NodeHostDisposedError} when this host is disposed. */
  assertLive(): void {
    if (this.#disposed) {
      throw new NodeHostDisposedError(this.constructor.name);
    }
  }

  /**
   * Releases what the host itself holds. Runs once, after every adopted value
   * is disposed. {@link disposed} is already `true`.
   */
  protected release(): void {}

  /**
   * Tells the host that a node it hosts dropped a kept value outside an
   * update of the files, such as a kept statement compile that another
   * compile replaced. A host attached to a frame store overrides it, so that
   * the next update of the store releases the interned nodes of the value.
   */
  keptValueDropped(): void {}

  /**
   * Disposes the adopted values and then the host. A second call does nothing.
   * @throws the error of the one disposal that failed, or an `AggregateError`
   *   of several, after every adopted value and the host were disposed.
   */
  [Symbol.dispose](): void {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    undisposedHosts.unregister(this);
    const errors: unknown[] = [];
    const attempt = (dispose: () => void): void => {
      try {
        dispose();
      } catch (error) {
        errors.push(error);
      }
    };
    for (const owned of this.#owned.splice(0).reverse()) {
      attempt(() => owned[Symbol.dispose]());
    }
    attempt(() => this.release());
    if (errors.length === 1) {
      throw errors[0];
    }
    if (errors.length > 1) {
      throw new AggregateError(errors, `${this.constructor.name} failed to dispose.`);
    }
  }
}
