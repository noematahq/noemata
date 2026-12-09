import { useContext } from 'react';
import { HTTPClientContext } from './http_client_context.tsx';

export function useHTTPClient() {
  const http = useContext(HTTPClientContext);
  if (!http) {
    throw new Error(
      `Expected HTTPClientContext to be defined, did you forget to use HTTPClientProvider?`,
    );
  }
  return http;
}
