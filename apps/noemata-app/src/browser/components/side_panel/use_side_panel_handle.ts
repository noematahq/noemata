import { useCallback, useMemo } from 'react';
import { useLocalStorage } from '../../hooks/use_local_storage.ts';
import type { PanelOpenState } from './side_panel_types.ts';

interface StoredState {
  isOpen: boolean;
}

function createDefaultStoredState(): StoredState {
  return { isOpen: false };
}

export function useSidePanelHandle(storageKey: string): PanelOpenState {
  const [state, setState] = useLocalStorage<StoredState>(storageKey, createDefaultStoredState);

  const open = useCallback(() => setState(() => ({ isOpen: true })), [setState]);
  const close = useCallback(() => setState(() => ({ isOpen: false })), [setState]);

  return useMemo(
    () => ({
      open,
      close,
      isOpen: state.isOpen,
    }),
    [open, close, state],
  );
}
