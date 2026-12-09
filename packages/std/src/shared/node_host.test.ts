import { describe, expect, it } from 'vitest';
import { collectGarbage } from '@noemata/dev-config/testing/collect_garbage.ts';
import { NodeHost, undisposedNodeHostCount } from './node_host.ts';
import { NodeHostDisposedError } from './node_host_errors.ts';

/** A host that appends `<name> released` to `log` when it releases what it holds. */
class LoggingHost extends NodeHost {
  readonly #name: string;
  readonly #log: string[];

  constructor(name: string, log: string[]) {
    super();
    this.#name = name;
    this.#log = log;
  }

  protected override release(): void {
    this.#log.push(`${this.#name} released`);
  }
}

function disposable(name: string, log: string[]): Disposable {
  return { [Symbol.dispose]: () => log.push(`${name} disposed`) };
}

function failing(message: string): Disposable {
  return {
    [Symbol.dispose]: () => {
      throw new Error(message);
    },
  };
}

function caught(run: () => void): unknown {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
}

describe('NodeHost', () => {
  it('disposes adopted values in reverse order before it releases what it holds', () => {
    const log: string[] = [];
    const host = new LoggingHost('host', log);
    host.adopt(disposable('first value', log));
    host.adopt(disposable('second value', log));

    host[Symbol.dispose]();
    host[Symbol.dispose]();

    expect({ log, disposed: host.disposed }).toEqual({
      log: ['second value disposed', 'first value disposed', 'host released'],
      disposed: true,
    });
  });

  it('disposes a host that a using declaration owns when the scope ends', () => {
    const log: string[] = [];
    {
      using host = new LoggingHost('scoped', log);
      host.adopt(disposable('value', log));
    }
    expect(log).toEqual(['value disposed', 'scoped released']);
  });

  it('throws a NodeHostDisposedError for a use after disposal', () => {
    const host = new LoggingHost('host', []);
    host[Symbol.dispose]();

    const errors = [
      caught(() => host.assertLive()),
      caught(() => host.adopt(disposable('late', []))),
    ];
    expect(
      errors.map((error) => ({
        named: NodeHostDisposedError.is(error),
        message: (error as Error).message,
      })),
    ).toEqual([
      { named: true, message: 'LoggingHost was used after its disposal.' },
      { named: true, message: 'LoggingHost was used after its disposal.' },
    ]);
  });

  it('disposes every adopted value and the host when disposals fail', () => {
    const log: string[] = [];
    const one = new LoggingHost('one', log);
    one.adopt(failing('first'));
    one.adopt(disposable('value', log));
    const several = new LoggingHost('several', log);
    several.adopt(failing('first'));
    several.adopt(failing('second'));

    const single = caught(() => one[Symbol.dispose]());
    const aggregate = caught(() => several[Symbol.dispose]());

    expect({
      log,
      single: (single as Error).message,
      aggregate: (aggregate as AggregateError).errors.map((error: Error) => error.message),
    }).toEqual({
      log: ['value disposed', 'one released', 'several released'],
      single: 'first',
      aggregate: ['second', 'first'],
    });
  });

  it('counts a host that owned a value and is garbage collected without disposal', async () => {
    await collectGarbage();
    const before = undisposedNodeHostCount();

    (() => {
      const host = new LoggingHost('disposed', []);
      host.adopt(disposable('value', []));
      host[Symbol.dispose]();
    })();
    await collectGarbage();
    const afterDisposed = undisposedNodeHostCount();

    (() => {
      new LoggingHost('owned nothing', []);
    })();
    await collectGarbage();
    const afterUnused = undisposedNodeHostCount();

    (() => {
      new LoggingHost('dropped', []).adopt(disposable('value', []));
    })();
    await collectGarbage();

    expect({
      disposed: afterDisposed - before,
      ownedNothing: afterUnused - afterDisposed,
      dropped: undisposedNodeHostCount() - afterUnused,
    }).toEqual({ disposed: 0, ownedNothing: 0, dropped: 1 });
  });
});
