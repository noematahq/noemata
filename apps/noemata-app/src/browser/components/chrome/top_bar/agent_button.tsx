import { LuBot } from 'react-icons/lu';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { useSidePanelContext } from '../../side_panel/use_side_panel_context.ts';
import { PanelToggleButton } from './panel_toggle_button.tsx';

/** Toggles the agent side panel, filled while the panel is open. */
export function AgentButton() {
  const { agent } = useSidePanelContext();
  return (
    <PanelToggleButton
      handle={agent}
      label="agent"
      icon={<LuBot />}
      activeIcon={
        <GradientIcon>
          <LuBot />
        </GradientIcon>
      }
    />
  );
}
