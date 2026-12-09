import { createContext } from 'react';
import type { APIClient } from '@noemata/specs/api/api_client.ts';
import type { Auth } from '../auth/types.ts';

export interface RouterContext {
  auth: Auth;
  client: APIClient;
}

export const RouterContext = createContext<RouterContext | null>(null);
