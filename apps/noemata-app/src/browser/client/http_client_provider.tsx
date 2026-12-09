import type { HTTPClient } from './http_client.ts';
import { HTTPClientContext } from './http_client_context.tsx';

export function HTTPClientProvider({
  children,
  http,
}: {
  children?: React.ReactNode;
  http: HTTPClient;
}) {
  return <HTTPClientContext.Provider value={http}>{children}</HTTPClientContext.Provider>;
}
