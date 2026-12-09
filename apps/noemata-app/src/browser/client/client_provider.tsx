import { useMemo } from 'react';
import type { APISpec } from '@noemata/specs/api/api.ts';
import { createClient } from '@noemata/api-client/create_client.ts';
import { ClientContext } from './client_provider_context.tsx';
import { useHTTPClient } from './use_http_client.ts';

/** Provides the API client, which sends through the `ky` instance of the enclosing `HTTPClientProvider`. */
export function ClientProvider({ children }: { children?: React.ReactNode }) {
  const http = useHTTPClient();
  const client = useMemo(() => createClient<APISpec>(http.ky), [http]);
  return <ClientContext.Provider value={client}>{children}</ClientContext.Provider>;
}
