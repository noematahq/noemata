import { LuBug } from 'react-icons/lu';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { useSidePanelContext } from '../../side_panel/use_side_panel_context.ts';
import { PanelToggleButton } from './panel_toggle_button.tsx';

/**
 * Toggles the debug side panel and stays filled while the panel is open. The
 * button is disabled when `enabled` is false and the panel is closed.
 */
export function DebugButton({ enabled }: { enabled: boolean }) {
  const { debug } = useSidePanelContext();
  return (
    <PanelToggleButton
      handle={debug}
      label="debug"
      icon={<LuBug />}
      activeIcon={
        <GradientIcon>
          <LuBug />
        </GradientIcon>
      }
      disabled={!enabled && !debug.isOpen}
    />
  );
}
