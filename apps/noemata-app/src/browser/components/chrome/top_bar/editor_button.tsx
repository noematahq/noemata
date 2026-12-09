import { LuFolderCode } from 'react-icons/lu';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { useSidePanelContext } from '../../side_panel/use_side_panel_context.ts';
import { PanelToggleButton } from './panel_toggle_button.tsx';

/** Toggles the file editor side panel, filled while the panel is open. */
export function EditorButton() {
  const { editor } = useSidePanelContext();
  return (
    <PanelToggleButton
      handle={editor}
      label="file editor"
      icon={<LuFolderCode />}
      activeIcon={
        <GradientIcon>
          <LuFolderCode />
        </GradientIcon>
      }
    />
  );
}
