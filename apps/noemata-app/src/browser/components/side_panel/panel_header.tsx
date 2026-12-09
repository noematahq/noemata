import { Box, HStack } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuX } from 'react-icons/lu';
import { IconButton } from '../../ui/icon_button.tsx';
import { edgeRule } from '../../ui/rule.ts';

export interface PanelHeaderProps {
  /**
   * The panel-controlled title element (e.g. a truncating label or a flush
   * editable input). It is wrapped to take the remaining width, so the panel
   * only styles the inner element, not its layout.
   */
  title: ReactNode;
  /** Panel-specific actions, rendered left of the shared close button. */
  actions?: ReactNode;
  /** Close this panel. */
  onClose(): void;
  /**
   * Draw the bottom border (default). Panels that render their own divider
   * flush underneath — e.g. the debug panel's tab bar — disable it.
   */
  bordered?: boolean;
}

/**
 * Shared chrome for the side panels (agent, notebook): a bordered header row
 * with the panel's {@link PanelHeaderProps.title} on the left, its own
 * {@link PanelHeaderProps.actions}, and a shared close button on the right. Each
 * panel owns what goes into the title and actions slots; this component only
 * standardises the surrounding layout and the close control. (Full-screen is a
 * region-wide mode driven from the top bar / ⌘⇧F, not a per-panel header
 * control.)
 */
export function PanelHeader({ title, actions, onClose, bordered = true }: PanelHeaderProps) {
  return (
    <HStack
      paddingLeft="xl"
      paddingRight="sm"
      paddingY="sm"
      {...(bordered ? edgeRule('bottom', 'border') : {})}
      gap="2xs"
    >
      <Box flexGrow={1} minW="0">
        {title}
      </Box>
      {actions}
      <IconButton size="xs" aria-label="Close panel" onClick={onClose}>
        <LuX />
      </IconButton>
    </HStack>
  );
}
