import { createContext } from 'react';
import type { DraftStatusResponse } from '@noemata/specs/api/deployment/deployment_specs.ts';

export interface DraftStatusContextValue {
  /**
   * The user's draft compared with the latest revision, or `null` before the
   * first successful response.
   */
  status: DraftStatusResponse | null;
  /**
   * Reloads the status. A failed request leaves the previous status in place.
   */
  reload(): Promise<DraftStatusResponse | null>;
}

export const DraftStatusContext = createContext<DraftStatusContextValue | null>(null);
