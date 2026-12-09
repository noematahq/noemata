import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { NodeHostEntry, unreleasedNodeHostLeaseCount } from './node_host_entry.ts';
import { NodeHostEntryRetiredError } from './node_host_entry_errors.ts';
import { NodeHostDisposedError } from './node_host_errors.ts';

/** An entry whose value appends `disposed` to `log` at each disposal. */
function loggingEntry(log: string[]): NodeHostEntry<Disposable> {
  return new NodeHostEntry({ [Symbol.dispose]: () => log.push('disposed') });
}

function state(entry: NodeHostEntry<Disposable>): { retired: boolean; disposed: boolean } {
  return { retired: entry.retired, disposed: entry.disposed };
}

describe('NodeHostEntry', () => {
  it('disposes the value at retirement when no lease is open', () => {
    const log: string[] = [];
    const entry = loggingEntry(log);
    entry.lease()[Symbol.dispose]();
    const inService = state(entry);

    entry.retire();
    entry.retire();

    expect({ inService, retired: state(entry), log }).toEqual({
      inService: { retired: false, disposed: false },
      retired: { retired: true, disposed: true },
      log: ['disposed'],
    });
  });

  it('disposes the value of a retired entry when its last lease is released', () => {
    const log: string[] = [];
    const entry = loggingEntry(log);
    const first = entry.lease();
    const second = entry.lease();

    entry.retire();
    const leased = state(entry);
    first[Symbol.dispose]();
    first[Symbol.dispose]();
    const oneOpen = state(entry);
    second[Symbol.dispose]();

    expect({ leased, oneOpen, released: state(entry), log }).toEqual({
      leased: { retired: true, disposed: false },
      oneOpen: { retired: true, disposed: false },
      released: { retired: true, disposed: true },
      log: ['disposed'],
    });
  });

  it('releases the lease of a using declaration when the scope ends', () => {
    const log: string[] = [];
    const entry = loggingEntry(log);
    {
      using lease = entry.lease();
      entry.retire();
      log.push(`leased: ${String(lease !== undefined && !entry.disposed)}`);
    }

    expect(log).toEqual(['leased: true', 'disposed']);
  });

  it('grants no lease after retirement and reports the retirement on an open lease', () => {
    const entry = loggingEntry([]);
    const lease = entry.lease();
    const inService = lease.retired;
    entry.retire();

    expect({ inService, retired: lease.retired }).toEqual({ inService: false, retired: true });
    expect(() => entry.lease()).toThrow(NodeHostEntryRetiredError);
    lease[Symbol.dispose]();
    expect(() => entry.lease()).toThrow(NodeHostEntryRetiredError);
  });

  it('disposes the value with open leases when the entry is disposed', () => {
    const log: string[] = [];
    const entry = loggingEntry(log);
    const lease = entry.lease();

    entry[Symbol.dispose]();
    const disposed = state(entry);
    lease[Symbol.dispose]();
    entry[Symbol.dispose]();

    expect({ disposed, log }).toEqual({
      disposed: { retired: true, disposed: true },
      log: ['disposed'],
    });
  });

  it('drops its value at disposal, so a lease that is kept afterwards retains no value', async () => {
    const built = (): { entry: NodeHostEntry<Disposable>; value: WeakRef<Disposable> } => {
      const value = { [Symbol.dispose]: () => {} };
      return { entry: new NodeHostEntry(value), value: new WeakRef(value) };
    };
    const { entry, value } = built();
    const lease = entry.lease();

    entry[Symbol.dispose]();
    await collectGarbage();

    let read: unknown;
    try {
      read = entry.value;
    } catch (error) {
      read = error;
    }
    expect({
      collected: value.deref() === undefined,
      read: NodeHostDisposedError.is(read) && read.message,
      retired: lease.retired,
    }).toEqual({
      collected: true,
      read: 'The value of a cache entry of a node host was used after its disposal.',
      retired: true,
    });
    lease[Symbol.dispose]();
  });

  it('counts and releases a lease that is garbage collected without release', async () => {
    const log: string[] = [];
    const entry = loggingEntry(log);
    await collectGarbage();
    const before = unreleasedNodeHostLeaseCount();

    (() => {
      entry.lease()[Symbol.dispose]();
    })();
    await collectGarbage();
    const afterReleased = unreleasedNodeHostLeaseCount();

    (() => {
      entry.lease();
    })();
    entry.retire();
    const retired = state(entry);
    await collectGarbage();

    expect({
      released: afterReleased - before,
      dropped: unreleasedNodeHostLeaseCount() - afterReleased,
      retired,
      collected: state(entry),
      log,
    }).toEqual({
      released: 0,
      dropped: 1,
      retired: { retired: true, disposed: false },
      collected: { retired: true, disposed: true },
      log: ['disposed'],
    });
  });
});
