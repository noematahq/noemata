import { Dialog, Portal } from '@chakra-ui/react';
import type { CommandStore } from './command_store.ts';
import type { Command } from './command_types.ts';
import type { UseCommandSearchOptions } from './use_command_search.ts';
import { CommandPalette } from './command_palette.tsx';

interface CommandModalProps {
  open: boolean;
  onClose: () => void;
  onExecute: (command: Command, query: string) => void;
  store: CommandStore;
  /**
   * Returns a link command's destination, or `undefined` for an action.
   */
  commandHref: (command: Command) => string | undefined;
  initialQuery?: string;
  searchOptions?: UseCommandSearchOptions;
  placeholder?: string;
}

/**
 * A command-palette dialog positioned near the top of the viewport.
 *
 * Wraps {@link CommandPalette} in a Chakra Dialog with a backdrop.
 */
export function CommandModal({
  open,
  onClose,
  onExecute,
  store,
  commandHref,
  initialQuery = '',
  searchOptions,
  placeholder,
}: CommandModalProps) {
  return (
    <Dialog.Root
      open={open}
      onOpenChange={(details) => {
        if (!details.open) {
          onClose();
        }
      }}
      placement="center"
      motionPreset="scale"
    >
      <Portal>
        <Dialog.Backdrop backdropFilter="blur(2px)" />
        <Dialog.Positioner>
          <Dialog.Content
            maxWidth="560px"
            overflow="hidden"
            aria-label="Command palette"
            boxShadow="none"
            borderRadius="none"
          >
            <CommandPalette
              store={store}
              commandHref={commandHref}
              initialQuery={initialQuery}
              searchOptions={searchOptions}
              placeholder={placeholder}
              onExecute={onExecute}
              onClose={onClose}
            />
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
