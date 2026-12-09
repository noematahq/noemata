import { createContext } from 'react';
import type { HTTPClient } from './http_client.ts';

export const HTTPClientContext = createContext<HTTPClient | undefined>(undefined);
