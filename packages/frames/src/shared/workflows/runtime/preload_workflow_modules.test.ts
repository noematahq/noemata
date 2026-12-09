import { describe, expect, it } from 'vitest';
import { isPromise } from '@noemata/std/is_promise.ts';
import type { Registry } from '../../blocks/runtime/registry.ts';
import { preloadWorkflowModules } from './preload_workflow_modules.ts';
import { createWorkflowRegistries } from './workflow_registries.ts';

/**
 * The subset of `types` a `get()` would still have to load. Awaits the loads
 * it starts, so a module never resolves after the test environment is gone.
 */
async function stillLazy<T>(registry: Registry<T>, types: readonly string[]): Promise<string[]> {
  const results = types.map((type) => [type, registry.get(type)] as const);
  await Promise.all(results.map(([, result]) => result));
  return results
    .filter(([, result]) => isPromise(result))
    .map(([type]) => type)
    .sort();
}

describe('preloadWorkflowModules', () => {
  it('leaves no compiler to load, the file-backed ones included', async () => {
    const registries = createWorkflowRegistries();
    await preloadWorkflowModules(registries);

    expect(await stillLazy(registries.compiler, registries.compiler.types())).toEqual([]);
  });
});
