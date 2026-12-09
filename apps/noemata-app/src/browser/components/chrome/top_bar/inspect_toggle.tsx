import { LuSquareMousePointer } from 'react-icons/lu';
import { GradientIcon } from '../../../ui/gradient_icon.tsx';
import { IconButton, type IconButtonProps } from '../../../ui/icon_button.tsx';
import type { InspectControl } from './top_bar_context.tsx';

interface InspectToggleProps extends Omit<IconButtonProps, 'aria-label' | 'onClick'> {
  /** The page's inspect-mode state, or `null` on a page without inspectable blocks. */
  control: InspectControl | null;
}

/**
 * Toggles inspect mode and shows a gradient icon while active. The button is
 * disabled when `control` is `null`.
 */
export function InspectToggle({ control, ...props }: InspectToggleProps) {
  const active = control?.active ?? false;
  return (
    <IconButton
      onClick={control?.onToggle}
      disabled={control === null}
      aria-label={active ? 'Exit inspect mode' : 'Inspect blocks'}
      aria-pressed={active}
      layerStyle="barButton"
      {...props}
    >
      {active ? (
        <GradientIcon>
          <LuSquareMousePointer />
        </GradientIcon>
      ) : (
        <LuSquareMousePointer />
      )}
    </IconButton>
  );
}
