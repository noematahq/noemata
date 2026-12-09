import { LuMaximize2, LuMinimize2, LuPanelRightDashed } from 'react-icons/lu';
import { useMetaKeyHeld } from '../../../hooks/use_meta_key_held.ts';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { IconButton, type IconButtonProps } from '../../../ui/icon_button.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';
import { useSidePanelContext } from '../../side_panel/use_side_panel_context.ts';

interface PanelsToggleButtonProps extends Omit<IconButtonProps, 'aria-label'> {}

/**
 * Top-bar button that shows/hides the whole side region, preserving which panels
 * are open. It keeps the `panel-right-dashed` glyph throughout, with the gradient
 * fill signalling whether the region is shown. While ⌘ is held it flips to a
 * full-screen toggle (icon and action), so the same control both reveals the
 * panels and expands them to fill the content area.
 */
export function PanelsToggleButton(props: PanelsToggleButtonProps) {
  const { visible, fullscreen, toggleAll, toggleFullscreen } = useSidePanelContext();
  const metaHeld = useMetaKeyHeld();

  if (metaHeld) {
    const fullscreenAction = 'Toggle full-screen';
    return (
      <Tooltip content={fullscreenAction} openDelay={200} showArrow>
        <IconButton
          onClick={toggleFullscreen}
          aria-label={fullscreenAction}
          aria-pressed={fullscreen}
          layerStyle="barButton"
          {...props}
        >
          {fullscreen ? <LuMinimize2 /> : <LuMaximize2 />}
        </IconButton>
      </Tooltip>
    );
  }

  const toggleAllAction = 'Toggle sidebar';
  return (
    <Tooltip content={toggleAllAction} openDelay={200} showArrow>
      <IconButton
        onClick={toggleAll}
        aria-label={toggleAllAction}
        aria-pressed={visible}
        layerStyle="barButton"
        {...props}
      >
        <GradientIcon active={visible}>
          <LuPanelRightDashed />
        </GradientIcon>
      </IconButton>
    </Tooltip>
  );
}
