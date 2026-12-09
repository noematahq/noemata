import { useContext } from 'react';
import {
  InspectSelectionContext,
  type InspectSelectionValue,
} from './inspect_selection_context.ts';

/** The inspect-mode selection of the enclosing `InspectModeProvider`. */
export function useInspectSelection(): InspectSelectionValue {
  const value = useContext(InspectSelectionContext);
  if (value === null) {
    throw new Error('useInspectSelection must be used within an InspectModeProvider.');
  }
  return value;
}
