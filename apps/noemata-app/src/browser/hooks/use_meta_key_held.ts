import { useEffect, useState } from 'react';

/**
 * Tracks whether the ⌘ (Meta) key is currently held down, window-wide. Used to
 * flip an affordance while the modifier is pressed (e.g. the panels button
 * becoming a full-screen toggle) without waiting for a click. Resets on blur so
 * a key-up that lands in another window can't leave it stuck true.
 */
export function useMetaKeyHeld(): boolean {
  const [held, setHeld] = useState(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Meta') {
        setHeld(true);
      }
    };
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.key === 'Meta') {
        setHeld(false);
      }
    };
    const reset = () => setHeld(false);

    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', reset);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', reset);
    };
  }, []);

  return held;
}
