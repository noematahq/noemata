import { useEffect, useState, type RefObject } from 'react';
import { overflowEdgesOf, type OverflowEdges } from './overflow_edges.ts';

/**
 * The edges of the horizontally scrolling element in `ref` that hide content.
 * Measures again when the element scrolls, when it or one of its children
 * resizes, and when `contentKey` changes, such as after children are added
 * or removed.
 */
export function useOverflowEdges(
  ref: RefObject<HTMLElement | null>,
  contentKey: unknown,
): OverflowEdges {
  const [edges, setEdges] = useState<OverflowEdges>({ start: false, end: false });
  useEffect(() => {
    const element = ref.current;
    if (element === null) {
      return;
    }
    const measure = () => {
      const next = overflowEdgesOf(element);
      setEdges((previous) =>
        previous.start === next.start && previous.end === next.end ? previous : next,
      );
    };
    // A ResizeObserver reports each observed element once when observation starts.
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) {
      observer.observe(child);
    }
    element.addEventListener('scroll', measure, { passive: true });
    return () => {
      observer.disconnect();
      element.removeEventListener('scroll', measure);
    };
  }, [ref, contentKey]);
  return edges;
}
