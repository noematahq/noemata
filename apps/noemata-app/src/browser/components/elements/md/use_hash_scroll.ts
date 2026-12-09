import { useLocation } from '@tanstack/react-router';
import { useEffect, useState, type RefObject } from 'react';

/** Input that ends the wait for a hash target, so a late match never moves the page. */
const USER_INPUT_EVENTS = ['keydown', 'pointerdown', 'wheel', 'touchstart'] as const;

/**
 * The `pathname#hash` target the page has scrolled to, and the hook instance
 * that scrolled. Shared by every instance, so a page with several Markdown
 * documents scrolls once per target. The owner clears it on unmount, so
 * returning to the page later scrolls again.
 */
let claim: { target: string; owner: symbol } | null = null;

/** The element id a URL hash names (the router's `hash` has no leading `#`). */
function hashTargetId(hash: string): string {
  try {
    return decodeURIComponent(hash);
  } catch {
    return hash;
  }
}

/**
 * When `enabled`, scrolls to the element inside `container` whose ID matches
 * the URL hash. Markdown headings can render after navigation, and the editor
 * loads lazily. If the target is absent, a `MutationObserver` checks the
 * container after DOM changes. The wait ends when an instance scrolls to the
 * target or the user provides keyboard, pointer, wheel, or touch input.
 */
export function useHashScroll(container: RefObject<HTMLElement | null>, enabled: boolean): void {
  const hash = useLocation({ select: (location) => location.hash });
  const pathname = useLocation({ select: (location) => location.pathname });
  const [owner] = useState(() => Symbol('useHashScroll'));

  useEffect(
    () => () => {
      if (claim?.owner === owner) {
        claim = null;
      }
    },
    [owner],
  );

  useEffect(() => {
    const root = container.current;
    if (!enabled || !root || hash === '') {
      return;
    }
    const target = `${pathname}#${hash}`;
    const selector = `#${CSS.escape(hashTargetId(hash))}`;
    /** Scrolls to the element if it exists; `true` once there is nothing left to wait for. */
    const scrollToTarget = (): boolean => {
      if (claim?.target === target) {
        return true;
      }
      const element = root.querySelector(selector);
      if (!element) {
        return false;
      }
      claim = { target, owner };
      element.scrollIntoView();
      return true;
    };
    if (scrollToTarget()) {
      return;
    }
    const observer = new MutationObserver(() => {
      if (scrollToTarget()) {
        stop();
      }
    });
    const stop = () => {
      observer.disconnect();
      for (const type of USER_INPUT_EVENTS) {
        window.removeEventListener(type, stop, { capture: true });
      }
    };
    observer.observe(root, { childList: true, subtree: true });
    for (const type of USER_INPUT_EVENTS) {
      window.addEventListener(type, stop, { capture: true, passive: true });
    }
    return stop;
  }, [container, enabled, hash, pathname, owner]);
}
