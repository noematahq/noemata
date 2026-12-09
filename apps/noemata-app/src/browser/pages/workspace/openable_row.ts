import type { KeyboardEvent } from 'react';

/**
 * Returns button semantics and click, Enter, and Space handlers for a row.
 * `open` sets `aria-current` when the row's file difference is displayed.
 */
export function openableRowProps(onOpen: () => void, open: boolean) {
  return {
    role: 'button',
    tabIndex: 0,
    'aria-current': open ? ('true' as const) : undefined,
    onClick: onOpen,
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        onOpen();
      }
    },
  };
}
