import { Checkbox } from '@chakra-ui/react';
import { LuCheck, LuMinus } from 'react-icons/lu';

/**
 * The checkbox box, drawing Lucide's `check` and `minus` icons for the
 * checked and indeterminate states: 12px with a 2.5 stroke in the 16px `sm`
 * box, so the glyph leaves 2px of fill on each side.
 */
export function CheckboxControl() {
  return (
    <Checkbox.Control>
      <Checkbox.Indicator
        boxSize="3"
        checked={<LuCheck strokeWidth={2.5} />}
        indeterminate={<LuMinus strokeWidth={2.5} />}
      />
    </Checkbox.Control>
  );
}
