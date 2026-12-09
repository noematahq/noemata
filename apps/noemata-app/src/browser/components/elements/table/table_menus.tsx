import { Menu, Portal } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuEllipsisVertical } from 'react-icons/lu';
import { IconButton } from '../../../ui/icon_button.tsx';
import { TABLE_HOVER_TRIGGER_CLASS } from './table_hover_reveal.ts';

interface HoverActionsTriggerProps {
  /** The button's accessible name. */
  label: string;
  onOpen: (rect: DOMRect) => void;
}

/**
 * The hover-revealed action button in a cell or header, sitting inline right
 * after the content it acts on rather than pinned to the cell's far edge — in a
 * wide column the two would otherwise be separated by a stretch of whitespace.
 *
 * Laid out in flow, not absolutely: `ROW_LINK_CSS` raises every interactive
 * descendant with `position: relative` so it stays clickable above a row's
 * stretched link, which would override an absolute trigger and drop it into flow
 * anyway — below the value, inflating the row (see `table_component`).
 *
 * A plain button (not a `Menu.Trigger`) so the whole table shares one menu per
 * kind instead of mounting one per cell; it reports its own rect so the shared
 * menu anchors under it. Being a `button` also suppresses row-click activation
 * and, in a header, the sort click.
 */
export function HoverActionsTrigger({ label, onOpen }: HoverActionsTriggerProps) {
  return (
    <IconButton
      aria-label={label}
      className={TABLE_HOVER_TRIGGER_CLASS}
      size="2xs"
      variant="subtle"
      flexShrink={0}
      onClick={(event) => {
        // The menu mounts during this click; without this the same click
        // reaches the menu's outside-click listener as it bubbles and closes
        // it again. It also keeps a cell, row or header click from firing.
        event.stopPropagation();
        onOpen(event.currentTarget.getBoundingClientRect());
      }}
    >
      <LuEllipsisVertical />
    </IconButton>
  );
}

interface AnchoredMenuProps {
  /** Where the menu anchors; `null` keeps it closed. */
  anchor: DOMRect | null;
  onClose: () => void;
  onSelect: (value: string) => void;
  /** Keep the menu open after a selection, for a menu of toggles. */
  closeOnSelect?: boolean;
  children: ReactNode;
}

/**
 * A quick menu anchored at a reported rect — the shell the table's cell,
 * header and columns menus share. One instance per kind serves the whole
 * table. Dispatches on the root's `onSelect`, not per-item `onClick`: the menu
 * item re-dispatches a synthetic click on pointerup, so `onClick` fires twice,
 * which cancels a toggle action right back out. Dismisses on outside-click /
 * Escape. The dense `sm` tier keeps it from swamping the row it belongs to.
 */
export function AnchoredMenu({
  anchor,
  onClose,
  onSelect,
  closeOnSelect = true,
  children,
}: AnchoredMenuProps) {
  if (anchor === null) {
    return null;
  }
  return (
    <Menu.Root
      open
      size="sm"
      closeOnSelect={closeOnSelect}
      onOpenChange={(details) => {
        if (!details.open) {
          onClose();
        }
      }}
      onSelect={({ value }) => onSelect(value)}
      positioning={{ placement: 'bottom-end', getAnchorRect: () => anchor }}
    >
      <Portal>
        <Menu.Positioner>
          <Menu.Content>{children}</Menu.Content>
        </Menu.Positioner>
      </Portal>
    </Menu.Root>
  );
}
