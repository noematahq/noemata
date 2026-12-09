import type { ReactNode } from 'react';
import { IconButton, type IconButtonProps } from '../../../ui/icon_button.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';
import type { SidePanelHandle } from '../../side_panel/side_panel_types.ts';

export interface PanelToggleButtonProps extends Omit<IconButtonProps, 'aria-label'> {
  /** The side-panel handle this button toggles. */
  handle: SidePanelHandle;
  /** Lowercase panel noun for the aria-label, e.g. `"notebook"`, `"file editor"`. */
  label: string;
  /** Icon shown while the panel is hidden. */
  icon: ReactNode;
  /** Icon shown while the panel is visible (a gradient-filled variant). */
  activeIcon: ReactNode;
}

/**
 * Top-bar button that toggles a side panel. Its gradient icon is the open/closed
 * indicator (the shared surface behind the whole panel-button group signals that
 * the side region is shown). The button-side peer of `usePanelToggleCommand`.
 */
export function PanelToggleButton({
  handle,
  label,
  icon,
  activeIcon,
  ...props
}: PanelToggleButtonProps) {
  const { isOpen } = handle;
  const action = `Toggle ${label} panel`;
  return (
    <Tooltip content={action} openDelay={200} showArrow>
      <IconButton
        onClick={() => (isOpen ? handle.close() : handle.open())}
        aria-label={action}
        aria-pressed={isOpen}
        variant="ghost"
        layerStyle="barButton"
        {...props}
      >
        {isOpen ? activeIcon : icon}
      </IconButton>
    </Tooltip>
  );
}
