import { useContext } from 'react';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import { BrowserCommandRegistryContext } from './browser_command_registry_context.ts';

/** Returns the shared command registry. Each run requires caller-owned IO and an abort signal. */
export function useBrowserCommandRegistry() {
  const registry = useContext(BrowserCommandRegistryContext);
  if (registry === null) {
    throw new CommandRequestError(
      'useBrowserCommandRegistry requires BrowserCommandRegistryProvider.',
    );
  }
  return registry;
}
