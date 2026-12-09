import { Box } from '@chakra-ui/react';
import { useEffect, useRef } from 'react';
import { useComponentRenderContext } from '@noemata/frames/browser/renderer/use_component_render_context.ts';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementLazy } from '@noemata/frames/shared/blocks/nodes/blocks/lazy/lazy_element.ts';

/**
 * Renders `@element/lazy`: the placeholder until an IntersectionObserver
 * reports the mount target on screen, then the child.
 *
 * A hidden element takes a render hold until the observer's first callback,
 * which keeps the renderer from reporting `stable`. If the callback reports an intersecting element, the child
 * renders. An offscreen element releases the hold without loading its child.
 */
export const LazyComponent: ComponentElement<ElementLazy> = ({ visible, setVisible, children }) => {
  // The mount target is the sentinel, so the placeholder's own height decides
  // how close the reader must scroll.
  const sentinel = useRef<HTMLDivElement>(null);
  const { holdStable } = useComponentRenderContext();

  useEffect(() => {
    if (visible || !sentinel.current) {
      return;
    }

    const release = holdStable();
    const observer = new IntersectionObserver((entries) => {
      release();
      if (entries.some((entry) => entry.isIntersecting)) {
        // One-way: stop observing before latching, so a mounted child is never
        // torn down when it scrolls back out.
        observer.disconnect();
        setVisible(true);
      }
    });

    observer.observe(sentinel.current);
    return () => {
      observer.disconnect();
      release();
    };
  }, [visible, setVisible, holdStable]);

  // Lets height-filling children resolve their height within the parent grid cell.
  return (
    <Box ref={sentinel} display="flex" flexDirection="column" flex="1" minH="0" minW="0">
      {children}
    </Box>
  );
};
