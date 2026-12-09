import { Box } from '@chakra-ui/react';
import { captureExcludeProps } from '../components/elements/inspectable/capture_exclude.ts';
import { outlineRule } from '../ui/rule.ts';

/**
 * A passive blue outline over its positioned parent — the same 2px highlight the
 * inspect shield draws, but non-interactive (no pointer events, no menu), and
 * independent of inspect mode. Rendered by an `@element/inspectable` while it is
 * the {@link useIsNodeHighlighted highlighted} node, so an external surface (the
 * debug panel on row hover, later the editor) can point at a rendered block. As
 * a sibling in normal flow it tracks the block through scroll for free.
 */
export function NodeHighlightBox() {
  return (
    <Box
      {...captureExcludeProps}
      position="absolute"
      inset="0"
      zIndex="overlay"
      colorPalette="blue"
      {...outlineRule('colorPalette.solid', { width: 2 })}
      pointerEvents="none"
    />
  );
}
