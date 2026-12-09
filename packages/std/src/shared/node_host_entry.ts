import { NodeHostEntryRetiredError } from './node_host_entry_errors.ts';
import { NodeHostDisposedError } from './node_host_errors.ts';

let collectedWithoutRelease = 0;

/**
 * The number of leases of this process that were garbage collected without
 * release. The count is 0 while every holder releases its lease.
 */
export function unreleasedNodeHostLeaseCount(): number {
  return collectedWithoutRelease;
}

/**
 * A lease on the value of a {@link NodeHostEntry}. The value stays undisposed
 * until the holder disposes the lease, unless the host itself is disposed
 * first. Disposing a lease a second time does nothing.
 */
export interface NodeHostLease extends Disposable {
  /**
   * Whether the host retired the entry. The value of a retired entry is
   * stale: the host builds a new entry for the next reader.
   */
  readonly retired: boolean;
}

/**
 * A cache entry of a node host: one disposable value and the number of leases
 * open on it.
 *
 * A user of the value holds a lease for as long as it reads the value: a
 * `using` declaration, the cleanup of a React effect, or the `DisposableStack`
 * of a workflow run. The host retires the entry when the value is stale or the
 * cache evicts it ({@link retire}), and removes the entry from its cache in the
 * same step, because a retired entry grants no lease. The value of a retired
 * entry is disposed when its last lease is released, so a reader that holds a
 * lease never reads a disposed value.
 *
 * The host disposes its entries when it is disposed, whether or not leases are
 * open ({@link Symbol.dispose}). A disposed entry holds no value, so a lease
 * that its holder keeps after the disposal of the host retains none.
 */
export class NodeHostEntry<T extends Disposable> implements Disposable {
  /** Counts each lease that is garbage collected before its release, and releases it. */
  static readonly #unreleased = new FinalizationRegistry<NodeHostEntry<Disposable>>((entry) => {
    collectedWithoutRelease += 1;
    entry.#release();
  });

  /** A class inside the entry class, so a lease reads the private state of its entry. */
  static readonly #Lease = class implements NodeHostLease {
    readonly #entry: NodeHostEntry<Disposable>;
    #released = false;

    constructor(entry: NodeHostEntry<Disposable>) {
      this.#entry = entry;
      NodeHostEntry.#unreleased.register(this, entry, this);
    }

    get retired(): boolean {
      return this.#entry.#retired;
    }

    [Symbol.dispose](): void {
      if (this.#released) {
        return;
      }
      this.#released = true;
      NodeHostEntry.#unreleased.unregister(this);
      this.#entry.#release();
    }
  };

  /** The value, or `null` once the entry is disposed. */
  #value: T | null;
  #leases = 0;
  #retired = false;

  constructor(value: T) {
    this.#value = value;
  }

  /**
   * The value of the entry. A reader holds a lease while it uses the value.
   * @throws {NodeHostDisposedError} when the entry is disposed.
   */
  get value(): T {
    if (this.#value === null) {
      throw new NodeHostDisposedError('The value of a cache entry of a node host');
    }
    return this.#value;
  }

  /** Whether {@link retire} or {@link Symbol.dispose} was called. */
  get retired(): boolean {
    return this.#retired;
  }

  /** Whether the value was disposed. */
  get disposed(): boolean {
    return this.#value === null;
  }

  /**
   * Opens a lease on the value. The value stays undisposed until the holder
   * disposes the returned lease, unless the host itself is disposed first.
   * @throws {NodeHostEntryRetiredError} when the entry is retired.
   */
  lease(): NodeHostLease {
    if (this.#retired) {
      throw new NodeHostEntryRetiredError();
    }
    this.#leases += 1;
    return new NodeHostEntry.#Lease(this);
  }

  /**
   * Takes the entry out of service. The value is disposed now when no lease
   * is open, and otherwise when the last lease is released. A second call does
   * nothing.
   */
  retire(): void {
    if (this.#retired) {
      return;
    }
    this.#retired = true;
    if (this.#leases === 0) {
      this[Symbol.dispose]();
    }
  }

  /**
   * Retires the entry and disposes the value, whether or not leases are open.
   * A lease released afterwards does nothing. A second call does nothing.
   */
  [Symbol.dispose](): void {
    const value = this.#value;
    if (value === null) {
      return;
    }
    this.#retired = true;
    this.#value = null;
    value[Symbol.dispose]();
  }

  #release(): void {
    this.#leases -= 1;
    if (this.#retired && this.#leases === 0) {
      this[Symbol.dispose]();
    }
  }
}
