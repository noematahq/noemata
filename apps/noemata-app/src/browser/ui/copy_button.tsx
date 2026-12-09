import { Clipboard } from '@chakra-ui/react';
import { LuCheck, LuCopy } from 'react-icons/lu';
import { IconButton } from './icon_button.tsx';

/** Icon button that copies `value` and briefly swaps to a check mark. */
export function CopyButton({ value, label = 'Copy' }: { value: string; label?: string }) {
  return (
    <Clipboard.Root value={value}>
      <Clipboard.Trigger asChild>
        <IconButton size="xs" aria-label={label}>
          <Clipboard.Indicator copied={<LuCheck />}>
            <LuCopy />
          </Clipboard.Indicator>
        </IconButton>
      </Clipboard.Trigger>
    </Clipboard.Root>
  );
}
