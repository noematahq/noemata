import { useContext } from 'react';
import { ClientContext } from './client_provider_context.tsx';

export function useClient() {
  const client = useContext(ClientContext);
  if (!client) {
    throw new Error(`Expected ClientContext to be defined, did you forget to use ClientProvider?`);
  }
  return client;
}
