import { useCallback, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { InspectActions } from './inspect_actions.tsx';
import {
  EMPTY_INSPECT_SELECTION,
  type InspectSelectionEntry,
  openInspectMenu,
  removeInspectEntry,
  selectInspectEntry,
} from './inspect_selection.ts';
import { InspectSelectionContext } from './inspect_selection_context.ts';
import { useInspectSelectionHosts } from './use_inspect_selection_hosts.ts';

/**
 * Shares one inspect-mode selection and actions menu across the boundaries
 * under an `InspectModeProvider`. A plain click or a right-click opens the
 * menu; a modifier click only changes the selection. Closing the menu
 * preserves the selection.
 */
export function InspectSelectionProvider({ children }: { children: React.ReactNode }) {
  const [selection, setSelection] = useState(EMPTY_INSPECT_SELECTION);
  const select = useCallback(
    (entry: InspectSelectionEntry, at: { x: number; y: number }, additive: boolean) =>
      setSelection((current) => selectInspectEntry(current, entry, at, additive)),
    [],
  );
  const openMenu = useCallback(
    (entry: InspectSelectionEntry, at: { x: number; y: number }) =>
      setSelection((current) => openInspectMenu(current, entry, at)),
    [],
  );
  const remove = useCallback(
    (id: string) => setSelection((current) => removeInspectEntry(current, id)),
    [],
  );
  // A click on another block opens a menu at a new anchor. Close a menu only
  // when its own anchor is still current.
  const closeMenu = useCallback(
    (at: { x: number; y: number }) =>
      setSelection((current) => (current.menuAt === at ? { ...current, menuAt: null } : current)),
    [],
  );
  const value = useMemo(
    () => ({ selection, select, openMenu, remove }),
    [selection, select, openMenu, remove],
  );
  const hosts = useInspectSelectionHosts(selection.entries);
  const { menuAt } = selection;

  return (
    <InspectSelectionContext.Provider value={value}>
      {children}
      {menuAt
        ? createPortal(
            // Keyed by the anchor so a click elsewhere positions a new menu.
            <InspectActions
              key={`${menuAt.x}:${menuAt.y}`}
              {...hosts}
              at={menuAt}
              onClose={() => closeMenu(menuAt)}
            />,
            document.body,
          )
        : null}
    </InspectSelectionContext.Provider>
  );
}
