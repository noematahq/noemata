import { useMemo, type ReactNode } from 'react';
import { useClient } from '../client/use_client.ts';
import { createPublicationAPI } from './publication_api.ts';
import { createBrowserCommandRegistry } from './create_browser_command_registry.ts';
import { BrowserCommandRegistryContext } from './browser_command_registry_context.ts';

/** Makes schema-based commands available throughout the authenticated app without adding UI. */
export function BrowserCommandRegistryProvider({ children }: { children: ReactNode }) {
  const client = useClient();
  const registry = useMemo(
    () => createBrowserCommandRegistry(client, createPublicationAPI(client)),
    [client],
  );
  return <BrowserCommandRegistryContext value={registry}>{children}</BrowserCommandRegistryContext>;
}
