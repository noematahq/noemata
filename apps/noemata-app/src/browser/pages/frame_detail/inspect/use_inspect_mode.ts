import { useCallback, useEffect, useState } from 'react';

export interface InspectMode {
  /** Whether inspect mode is on — provided to the renderer via `InspectModeProvider`. */
  active: boolean;
  /** Toggle inspect mode (driven by the top-bar button). */
  toggle: () => void;
  /** Force inspect mode off (e.g. after an inspect action runs). */
  deactivate: () => void;
}

/**
 * Page-local inspect-mode state for the frame detail page. The toggle lives in
 * the top bar (chrome subtree) and `active` is provided to the renderer subtree
 * via `InspectModeProvider`. Escape exits while active.
 */
export function useInspectMode(): InspectMode {
  const [active, setActive] = useState(false);
  const toggle = useCallback(() => setActive((value) => !value), []);
  const deactivate = useCallback(() => setActive(false), []);

  useEffect(() => {
    if (!active) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        setActive(false);
      }
    }
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [active]);

  return { active, toggle, deactivate };
}
