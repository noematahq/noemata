import { useContext } from 'react';
import type { CurrentViewRegistry } from './current_view_context.ts';
import { CurrentViewRegistryContext } from './current_view_context.ts';

/** Returns the shared current view registry. */
export function useCurrentViewRegistry(): CurrentViewRegistry {
  const registry = useContext(CurrentViewRegistryContext);
  if (!registry) {
    throw new Error('Expected CurrentViewProvider to be defined.');
  }
  return registry;
}
