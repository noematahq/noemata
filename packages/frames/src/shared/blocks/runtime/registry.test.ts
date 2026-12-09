import { describe, expect, test, vi } from 'vitest';
import { Registry } from './registry.ts';
import {
  RegistryGroupTypeMissingError,
  RegistryTypeNotRegisteredError,
} from './registry_errors.ts';
import type { Reducer } from './reducer.ts';
import { nullResult } from './reducer.ts';

function createMockReducer(): Reducer {
  return { reduce: vi.fn(() => nullResult()) };
}

describe('Registry', () => {
  test('returns instance synchronously after loading', async () => {
    const registry = new Registry<Reducer>();
    const reducer = createMockReducer();

    registry.register('@block/panel', async () => () => reducer);

    // First call returns a promise.
    const result = registry.get('@block/panel');
    expect(result).toBeInstanceOf(Promise);
    await result;

    // Second call returns synchronously.
    const cached = registry.get('@block/panel');
    expect(cached).toBe(reducer);
  });

  test('deduplicates in-flight loading promises', async () => {
    const registry = new Registry<Reducer>();
    const factory = vi.fn(() => createMockReducer());

    registry.register('@block/test', async () => factory);

    const p1 = registry.get('@block/test');
    const p2 = registry.get('@block/test');

    expect(p1).toBe(p2);

    await p1;
    expect(factory).toHaveBeenCalledOnce();
  });

  test('throws RegistryTypeNotRegisteredError for unknown types', () => {
    const registry = new Registry<Reducer>();
    expect(() => registry.get('@block/unknown')).toThrow(RegistryTypeNotRegisteredError);
  });

  test('throws on duplicate registration', () => {
    const registry = new Registry<Reducer>();
    registry.register('@block/test', async () => () => createMockReducer());
    expect(() => {
      registry.register('@block/test', async () => () => createMockReducer());
    }).toThrow('already registered');
  });

  test('returns a registered value synchronously', () => {
    const registry = new Registry<Reducer>();
    const reducer = createMockReducer();

    registry.registerValue('@block/test', reducer);

    expect(registry.get('@block/test')).toBe(reducer);
  });

  test('returns a falsy registered value synchronously', () => {
    const registry = new Registry<number>();

    registry.registerValue('zero', 0);

    expect(registry.get('zero')).toBe(0);
  });

  test('rejects duplicate loader and value registrations', () => {
    const registry = new Registry<Reducer>();
    registry.registerValue('@block/value', createMockReducer());
    registry.register('@block/loader', async () => () => createMockReducer());

    expect(() => {
      registry.register('@block/value', async () => () => createMockReducer());
    }).toThrow('already registered');
    expect(() => {
      registry.registerValue('@block/loader', createMockReducer());
    }).toThrow('already registered');
  });

  test('unregisters a registered value', () => {
    const registry = new Registry<Reducer>();
    registry.registerValue('@block/test', createMockReducer());

    registry.unregister('@block/test');

    expect(registry.has('@block/test')).toBe(false);
    expect(() => registry.get('@block/test')).toThrow(RegistryTypeNotRegisteredError);
  });

  test('has() returns correct values', () => {
    const registry = new Registry<Reducer>();
    expect(registry.has('@block/test')).toBe(false);
    registry.register('@block/test', async () => () => createMockReducer());
    expect(registry.has('@block/test')).toBe(true);
  });

  test('types() lists registered types in registration order without loading them', () => {
    const registry = new Registry<Reducer>();
    const factory = vi.fn(() => createMockReducer());
    expect(registry.types()).toEqual([]);

    registry.register('@block/beta', async () => factory);
    registry.register('@block/alpha', async () => factory);

    expect(registry.types()).toEqual(['@block/beta', '@block/alpha']);
    expect(factory).not.toHaveBeenCalled();
  });

  test('preload() warms registered types and skips unknown ones', async () => {
    const registry = new Registry<Reducer>();
    const loadedFactory = vi.fn(() => createMockReducer());
    const skippedFactory = vi.fn(() => createMockReducer());

    registry.register('@block/loaded', async () => loadedFactory);
    registry.register('@block/skipped', async () => skippedFactory);

    await registry.preload(['@block/loaded', '@block/unknown']);

    // Preloaded type now resolves synchronously from cache.
    expect(registry.get('@block/loaded')).not.toBeInstanceOf(Promise);
    expect(loadedFactory).toHaveBeenCalledOnce();

    // Unknown types are ignored; untouched types stay lazy.
    expect(skippedFactory).not.toHaveBeenCalled();
    expect(registry.get('@block/skipped')).toBeInstanceOf(Promise);
  });

  test('getAsync() returns one promise per type, fulfilled once the type has loaded', async () => {
    const registry = new Registry<Reducer>();
    const reducer = createMockReducer();
    registry.register('@block/panel', async () => () => reducer);

    const loading = registry.getAsync('@block/panel');
    expect(loading).toBe(registry.get('@block/panel'));
    expect(loading).not.toHaveProperty('status');
    await loading;

    expect(registry.getAsync('@block/panel')).toBe(loading);
    expect(loading).toMatchObject({ status: 'fulfilled', value: reducer });
  });

  test('getAsync() returns a fulfilled promise for a registered value', async () => {
    const registry = new Registry<Reducer>();
    const reducer = createMockReducer();
    registry.registerValue('@block/panel', reducer);

    const load = registry.getAsync('@block/panel');
    expect(load).toMatchObject({ status: 'fulfilled', value: reducer });
    expect(registry.getAsync('@block/panel')).toBe(load);
    await expect(load).resolves.toBe(reducer);
  });

  test('getAsync() starts a new load after a failed one and after unregister', async () => {
    const registry = new Registry<Reducer>();
    const reducer = createMockReducer();
    const loader = vi
      .fn<() => Promise<() => Reducer>>()
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValue(() => reducer);
    registry.register('@block/panel', loader);

    const failed = registry.getAsync('@block/panel');
    await expect(failed).rejects.toThrow('chunk failed');

    const retried = registry.getAsync('@block/panel');
    expect(retried).not.toBe(failed);
    await expect(retried).resolves.toBe(reducer);

    registry.unregister('@block/panel');
    registry.register('@block/panel', loader);
    expect(registry.getAsync('@block/panel')).not.toBe(retried);
  });

  test('answers the types it does not register from its parent', async () => {
    const parent = new Registry<string>();
    parent.registerValue('shared', 'from parent');
    parent.registerValue('shadowed', 'parent value');
    const child = new Registry<string>(parent);
    child.registerValue('shadowed', 'child value');
    child.registerValue('own', 'child only');

    expect({
      shared: child.get('shared'),
      shadowed: child.get('shadowed'),
      own: child.get('own'),
      sharedAsync: await child.getAsync('shared'),
      has: [child.has('shared'), parent.has('own')],
      types: child.types(),
    }).toEqual({
      shared: 'from parent',
      shadowed: 'child value',
      own: 'child only',
      sharedAsync: 'from parent',
      has: [true, false],
      types: ['shadowed', 'own', 'shared'],
    });
    expect(() => child.get('missing')).toThrow(RegistryTypeNotRegisteredError);
  });

  test('answers a type from the first parent that has it', async () => {
    const first = new Registry<string>();
    first.registerValue('both', 'first value');
    const second = new Registry<string>();
    second.registerValue('both', 'second value');
    second.registerValue('second', 'second only');
    const child = new Registry<string>(first, second);

    expect({
      both: child.get('both'),
      second: child.get('second'),
      secondAsync: await child.getAsync('second'),
      has: child.has('second'),
      types: child.types(),
    }).toEqual({
      both: 'first value',
      second: 'second only',
      secondAsync: 'second only',
      has: true,
      types: ['both', 'second'],
    });
    expect(() => child.get('missing')).toThrow(RegistryTypeNotRegisteredError);
  });

  describe('groups', () => {
    test('loading one member fulfills every member without another load', async () => {
      const registry = new Registry<string>();
      const load = vi.fn(async () => ({ a: 'A', b: 'B' }));
      registry.registerGroup(['a', 'b'], load);

      await registry.getAsync('a');
      const b = registry.getAsync('b') as Promise<string> & { status?: string; value?: string };

      expect({
        loads: load.mock.calls.length,
        a: registry.get('a'),
        b: registry.get('b'),
        bPromise: { status: b.status, value: b.value },
      }).toEqual({ loads: 1, a: 'A', b: 'B', bPromise: { status: 'fulfilled', value: 'B' } });
    });

    test('marks a member requested while the group loads as fulfilled when it resolves', async () => {
      const registry = new Registry<string>();
      registry.registerGroup(['a', 'b'], async () => ({ a: 'A', b: 'B' }));

      const a = registry.getAsync('a');
      const b = registry.getAsync('b') as Promise<string> & { status?: string };
      await a;

      expect(b.status).toBe('fulfilled');
    });

    test('preloadGroups loads the groups of the registry and its parents', async () => {
      const parent = new Registry<string>();
      parent.registerGroup(['p'], async () => ({ p: 'P' }));
      const child = new Registry<string>(parent);
      child.registerGroup(['c'], async () => ({ c: 'C' }));

      await child.preloadGroups();

      expect({ p: child.get('p'), c: child.get('c') }).toEqual({ p: 'P', c: 'C' });
    });

    test('retries a failed group load on the next get', async () => {
      const registry = new Registry<string>();
      const load = vi
        .fn<() => Promise<Record<string, string>>>()
        .mockRejectedValueOnce(new Error('chunk failed'))
        .mockResolvedValueOnce({ a: 'A' });
      registry.registerGroup(['a'], load);

      await expect(registry.getAsync('a')).rejects.toThrow('chunk failed');

      expect(await registry.getAsync('a')).toBe('A');
    });

    test('rejects when the module lacks a member', async () => {
      const registry = new Registry<string>();
      registry.registerGroup(['a', 'b'], async () => ({ a: 'A' }));

      await expect(registry.getAsync('a')).rejects.toThrow(RegistryGroupTypeMissingError);
    });

    test('throws when a member is already registered', () => {
      const registry = new Registry<string>();
      registry.registerValue('a', 'A');

      expect(() => registry.registerGroup(['a'], async () => ({ a: 'A' }))).toThrow(
        'already registered',
      );
    });
  });
});
