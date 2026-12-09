import { useContext } from 'react';
import { DraftStatusContext, type DraftStatusContextValue } from './draft_status_context.ts';

/** Returns the draft status shared by the top bar and the publish page. */
export function useDraftStatus(): DraftStatusContextValue {
  const value = useContext(DraftStatusContext);
  if (value === null) {
    throw new Error('useDraftStatus requires DraftStatusProvider.');
  }
  return value;
}
