import { useContext, useEffect } from 'react';
import type { Engine } from '@noemata/frames/shared/blocks/runtime/engine.ts';
import { RuntimeRegistryContext } from './runtime_registry_context.ts';

/**
 * Registers `engine` under `id` in the {@link RuntimeRegistry} while mounted,
 * unregistering it on unmount or when either changes. A `null`/absent `id` or
 * `engine` registers nothing, and the hook no-ops entirely when no
 * {@link RuntimeRegistryProvider} is present — so a renderer can call it
 * unconditionally even when rendered standalone (e.g. a Storybook story, or the
 * notebook editor) without depending on the registry being provided.
 */
export function useRegisterRuntime(id: string | null | undefined, engine: Engine | null): void {
  const registry = useContext(RuntimeRegistryContext);
  useEffect(() => {
    if (!registry || !id || !engine) {
      return;
    }
    return registry.register(id, engine);
  }, [registry, id, engine]);
}
