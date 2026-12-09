import type { ReactNode } from 'react';
import ky from 'ky';
import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createClient } from '@noemata/api-client/create_client.ts';
import type { APISpec } from '@noemata/specs/api/api.ts';
import { ClientContext } from '../client/client_provider_context.tsx';
import { BrowserCommandRegistryProvider } from './browser_command_registry_provider.tsx';
import { useBrowserCommandRegistry } from './use_browser_command_registry.ts';

describe('browser command registry provider', () => {
  it('provides and retains the executable registry for the authenticated client', () => {
    const client = createClient<APISpec>(ky.create());
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ClientContext.Provider value={client}>
        <BrowserCommandRegistryProvider>{children}</BrowserCommandRegistryProvider>
      </ClientContext.Provider>
    );
    const { result, rerender } = renderHook(useBrowserCommandRegistry, { wrapper });
    const registry = result.current;
    expect(registry.specs().map((spec) => spec.name)).toEqual([
      'publish',
      ['publish', 'preview'],
      'status',
      ['workflow', 'list'],
      ['resource', 'list'],
      ['connector', 'list'],
      ['secret', 'list'],
      ['resource', 'analyze'],
      ['workflow', 'enable'],
      ['workflow', 'disable'],
      ['resource', 'enable'],
      ['resource', 'disable'],
      ['connector', 'enable'],
      ['connector', 'disable'],
      ['workflow', 'create'],
      ['resource', 'create'],
      ['connector', 'create'],
      ['secret', 'create'],
      ['secret', 'set'],
    ]);
    rerender();
    expect(result.current).toBe(registry);
  });
});
