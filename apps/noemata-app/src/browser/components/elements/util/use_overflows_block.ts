import { useLayoutEffect, useState } from 'react';

/**
 * Returns refs for the viewport and content, whether the content is taller than
 * the viewport, and the content width in CSS pixels when it exceeds the
 * viewport width by more than 1 px. `contentWidth` is `null` otherwise.
 */
export function useOverflowsBlock() {
  const [viewport, setViewport] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [overflows, setOverflows] = useState(false);
  const [contentWidth, setContentWidth] = useState<number | null>(null);

  useLayoutEffect(() => {
    if (viewport === null || content === null) {
      return;
    }
    const measure = () => {
      setOverflows(content.offsetHeight > viewport.clientHeight + 1);
      // `offsetWidth` rounding can make fitting content appear up to 1 px wider.
      setContentWidth(content.offsetWidth > viewport.clientWidth + 1 ? content.offsetWidth : null);
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(viewport);
    observer.observe(content);
    return () => observer.disconnect();
  }, [viewport, content]);

  return { viewportRef: setViewport, contentRef: setContent, overflows, contentWidth };
}
