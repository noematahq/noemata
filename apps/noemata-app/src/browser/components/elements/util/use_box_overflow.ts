import { useCallback, useEffect, useRef, useState, type RefCallback } from 'react';
import type { BoxOverflow } from '@noemata/frames-schema/blocks/nodes/blocks/layout_options.ts';
import { stepsLength } from './steps.ts';

/** Fades clipped content over the final 12 spacing steps. */
const FADE_MASK = `linear-gradient(to bottom, black calc(100% - ${stepsLength(12)}), transparent)`;

const NO_STYLES = {};

/**
 * Returns overflow styles and a ref for a box. With `overflow: 'fade'`, the
 * mask appears only when content overflows `height` or `max_height`.
 */
export function useBoxOverflow(overflow: BoxOverflow | undefined): {
  ref: RefCallback<HTMLElement>;
  styles: Record<string, unknown>;
} {
  const element = useRef<HTMLElement | null>(null);
  const ref = useCallback((node: HTMLElement | null) => {
    element.current = node;
  }, []);
  const [overflowing, setOverflowing] = useState(false);

  useEffect(() => {
    const box = element.current;
    if (overflow !== 'fade' || box === null) {
      return;
    }
    const measure = () => setOverflowing(box.scrollHeight > box.clientHeight);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    // The box keeps its size when its limit caps it, so watch the content as well.
    for (const child of box.children) {
      observer.observe(child);
    }
    return () => observer.disconnect();
  }, [overflow]);

  if (overflow === undefined) {
    return { ref, styles: NO_STYLES };
  }
  return {
    ref,
    styles:
      overflow === 'fade'
        ? { overflowY: 'hidden', ...(overflowing && { maskImage: FADE_MASK }) }
        : { overflowY: 'auto' },
  };
}
