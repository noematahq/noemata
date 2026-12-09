import { IconButton, type IconButtonProps } from '../icon_button.tsx';
import { Tooltip } from '../tooltip.tsx';
import { ColorModeIcon } from './color_mode_icon.tsx';
import { useColorMode } from './use_color_mode.ts';

interface ColorModeButtonProps extends Omit<IconButtonProps, 'aria-label'> {}

export function ColorModeButton(props: ColorModeButtonProps) {
  const { toggleColorMode } = useColorMode();
  return (
    <Tooltip content="Toggle color mode" openDelay={200} showArrow>
      <IconButton
        onClick={toggleColorMode}
        aria-label="Toggle color mode"
        layerStyle="barButton"
        {...props}
      >
        <ColorModeIcon />
      </IconButton>
    </Tooltip>
  );
}
