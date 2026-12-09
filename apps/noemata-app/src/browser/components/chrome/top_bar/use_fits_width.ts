import { useLayoutEffect, useState } from 'react';

/**
 * Returns refs for a container and its natural-width content, plus whether
 * the content fits. Recalculates the result when either element resizes.
 *
 * Keep the measured content at its natural width, such as with an out-of-flow
 * copy using `width: max-content`. Otherwise the container can shrink the
 * content before the measurement.
 */
export function useFitsWidth() {
  const [container, setContainer] = useState<HTMLElement | null>(null);
  const [content, setContent] = useState<HTMLElement | null>(null);
  const [fits, setFits] = useState(true);

  // Measure before paint to avoid briefly showing an overflowing trail.
  useLayoutEffect(() => {
    if (container === null || content === null) {
      return;
    }
    // Allow one pixel for browser width rounding.
    const measure = () => setFits(content.offsetWidth <= container.clientWidth + 1);
    measure();
    if (typeof ResizeObserver === 'undefined') {
      return;
    }
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(content);
    return () => observer.disconnect();
  }, [container, content]);

  return { containerRef: setContainer, contentRef: setContent, fits };
}
