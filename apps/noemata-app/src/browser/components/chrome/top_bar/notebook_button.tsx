import { LuNotepadText } from 'react-icons/lu';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { useSidePanelContext } from '../../side_panel/use_side_panel_context.ts';
import { PanelToggleButton } from './panel_toggle_button.tsx';

/** Toggles the notebook side panel, filled while the panel is open. */
export function NotebookButton() {
  const { notebook } = useSidePanelContext();
  return (
    <PanelToggleButton
      handle={notebook}
      label="notebook"
      icon={<LuNotepadText />}
      activeIcon={
        <GradientIcon>
          <LuNotepadText />
        </GradientIcon>
      }
    />
  );
}
