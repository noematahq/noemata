import { useEffect, useState } from 'react';

/**
 * Returns `false` on first paint, then `true` on the next frame, so a
 * component can transition between two states by rendering its initial
 * style first and the target style second. Pass `skip` to start in the
 * target state immediately.
 *
 * Pairs with a CSS `transition` on the properties being animated.
 */
export function useEnterTransition(skip = false): boolean {
  const [entered, setEntered] = useState<boolean>(skip);

  useEffect(() => {
    if (entered) {
      return;
    }
    const handle = requestAnimationFrame(() => setEntered(true));
    return () => cancelAnimationFrame(handle);
  }, [entered]);

  return entered;
}
