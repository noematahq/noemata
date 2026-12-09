import { createContext } from 'react';
import type { APIClient } from '@noemata/specs/api/api_client.ts';

export const ClientContext = createContext<APIClient | undefined>(undefined);
