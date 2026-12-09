import { createContext, useContext } from 'react';
import type { DBEngine } from '@noemata/frames/shared/db/db_engine.ts';

export const DBEngineReactContext = createContext<DBEngine | null>(null);

/** Read the {@link DBEngine} from context. Must be inside {@link DBEngineProvider}. */
export function useDBEngine(): DBEngine {
  const engine = useContext(DBEngineReactContext);
  if (!engine) {
    throw new Error('useDBEngine must be used within DBEngineProvider');
  }
  return engine;
}
