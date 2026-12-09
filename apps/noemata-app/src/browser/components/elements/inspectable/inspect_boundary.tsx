import { Box } from '@chakra-ui/react';
import { type RefObject, useEffect, useId, useState } from 'react';
import { outlineRule } from '../../../ui/rule.ts';
import { captureExcludeProps } from './capture_exclude.ts';
import type { InspectActionHosts } from './inspect_action.ts';
import type { InspectSelectionEntry } from './inspect_selection.ts';
import { useInspectSelection } from './use_inspect_selection.ts';

interface InspectBoundaryProps {
  /** Captures the block as a standalone block. */
  capture: InspectSelectionEntry['capture'];
  /** The boundary's wrapper, which spans the block's rendered extent. */
  wrapper: RefObject<HTMLElement | null>;
  /** The actions for this block alone. */
  hosts: InspectActionHosts;
}

/**
 * The active inspect surface for one boundary — a shield that absolutely covers
 * the block (`inset: 0` within the block's `position: relative` wrapper). Sitting
 * on top of the block, it does three things at once while inspect mode is on:
 *
 * 1. **blocks the block's own interactions** — hovers and clicks land on the
 *    shield, never the content, so tooltips don't open and buttons/links don't
 *    activate;
 * 2. **highlights** the block while it is selected or the top-most boundary
 *    under the cursor;
 * 3. **selects** the block on click, which opens the contextual-actions menu.
 *    A click with ⌘, Ctrl or Shift held adds the block to the selection or
 *    removes it without opening the menu. A right-click opens the menu for
 *    the selection.
 *
 * It's a sibling of the block (not a child), so the block's own `overflow`
 * can't clip it; and being in normal flow it tracks the block through scroll —
 * including elastic overscroll, which a `position: fixed` overlay can't follow.
 */
export function InspectBoundary({ capture, wrapper, hosts }: InspectBoundaryProps) {
  const id = useId();
  const [hovered, setHovered] = useState(false);
  const { selection, select, openMenu, remove } = useInspectSelection();
  const selected = selection.entries.some((entry) => entry.id === id);

  useEffect(() => () => remove(id), [id, remove]);

  return (
    <Box
      {...captureExcludeProps}
      position="absolute"
      inset="0"
      zIndex="overlay"
      cursor="default"
      colorPalette="blue"
      data-selected={selected ? '' : undefined}
      bg={selected ? 'colorPalette.solid/10' : undefined}
      {...outlineRule(hovered || selected ? 'colorPalette.solid' : 'transparent', { width: 2 })}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onMouseDown={(event) => {
        // A Shift-click would otherwise extend the page's text selection.
        event.preventDefault();
      }}
      onClick={(event) => {
        event.preventDefault();
        const element = wrapper.current;
        // Mounted whenever this can run — the shield is a child of the wrapper
        // the ref points at; the check satisfies its type.
        if (element) {
          select(
            { id, capture, element, hosts },
            { x: event.clientX, y: event.clientY },
            event.metaKey || event.ctrlKey || event.shiftKey,
          );
        }
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        const element = wrapper.current;
        if (element) {
          openMenu({ id, capture, element, hosts }, { x: event.clientX, y: event.clientY });
        }
      }}
    />
  );
}
