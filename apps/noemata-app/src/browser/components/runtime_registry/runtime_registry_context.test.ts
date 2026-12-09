import { describe, expect, it } from 'vitest';
import type { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';
import { RuntimeRegistry } from './runtime_registry_context.ts';

/** A stand-in engine — the registry only ever stores/compares the reference. */
function engine(): Engine {
  return {} as Engine;
}

describe('RuntimeRegistry', () => {
  it('is empty before anything is registered', () => {
    const registry = new RuntimeRegistry();
    expect(registry.list()).toEqual([]);
    expect(registry.get('primary')).toBeUndefined();
  });

  it('registers and reads back a runtime by id', () => {
    const registry = new RuntimeRegistry();
    const primary = engine();
    registry.register('primary', primary);
    expect(registry.get('primary')).toBe(primary);
    expect(registry.list()).toEqual([{ id: 'primary', engine: primary }]);
  });

  it('lists every registered runtime in registration order', () => {
    const registry = new RuntimeRegistry();
    const primary = engine();
    const notebook = engine();
    registry.register('primary', primary);
    registry.register('notebook', notebook);
    expect(registry.list()).toEqual([
      { id: 'primary', engine: primary },
      { id: 'notebook', engine: notebook },
    ]);
  });

  it('unregisters via the returned fallback', () => {
    const registry = new RuntimeRegistry();
    const unregister = registry.register('primary', engine());
    unregister();
    expect(registry.get('primary')).toBeUndefined();
    expect(registry.list()).toEqual([]);
  });

  it('replaces the runtime when the same id is registered again', () => {
    const registry = new RuntimeRegistry();
    const first = engine();
    const second = engine();
    registry.register('primary', first);
    registry.register('primary', second);
    expect(registry.get('primary')).toBe(second);
    expect(registry.list()).toEqual([{ id: 'primary', engine: second }]);
  });

  it('does not let a stale unregister clobber a newer runtime at the same id', () => {
    const registry = new RuntimeRegistry();
    const first = engine();
    const second = engine();
    const unregisterFirst = registry.register('primary', first);
    registry.register('primary', second);
    // The first runtime's cleanup fires after the second claimed the id — it
    // must not remove the second.
    unregisterFirst();
    expect(registry.get('primary')).toBe(second);
  });
});
