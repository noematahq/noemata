import { useState } from 'react';
import { RuntimeRegistry, RuntimeRegistryContext } from './runtime_registry_context.ts';

/** Provides the shared {@link RuntimeRegistry} to the component tree. */
export function RuntimeRegistryProvider({ children }: { children: React.ReactNode }) {
  const [registry] = useState(() => new RuntimeRegistry());
  return (
    <RuntimeRegistryContext.Provider value={registry}>{children}</RuntimeRegistryContext.Provider>
  );
}
