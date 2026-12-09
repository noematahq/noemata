import { Button, Dialog, Portal, Text } from '@chakra-ui/react';

/**
 * Why closing the flyout needs confirmation: the user has answered or is
 * answering questions, or the command is applying its answers.
 */
export type CommandRunCloseWarning =
  { answering: Record<string, never> } | { committing: Record<string, never> };

export interface CommandRunCloseDialogProps {
  /** The command's words, such as `publish`. */
  command: string;
  /** The warning to show, or `null` when the dialog is closed. */
  warning: CommandRunCloseWarning | null;
  onConfirm(): void;
  onCancel(): void;
}

/** Confirms closing a command run that would lose answers or stop a commit. */
export function CommandRunCloseDialog({
  command,
  warning,
  onConfirm,
  onCancel,
}: CommandRunCloseDialogProps) {
  const committing = warning !== null && 'committing' in warning;
  return (
    <Dialog.Root
      role="alertdialog"
      open={warning !== null}
      onOpenChange={(details) => {
        if (!details.open) {
          onCancel();
        }
      }}
      placement="center"
      motionPreset="scale"
    >
      <Portal>
        {/* The flyout sits on the popover layer; the dialog mounts after it on the same layer. */}
        <Dialog.Backdrop zIndex="popover" />
        <Dialog.Positioner zIndex="popover">
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>
                {committing ? `Stop ${command}?` : 'Discard your answers?'}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Text color="fg.muted">
                {committing
                  ? `The server may have started a change. Closing stops the page from waiting, but the change can still finish.`
                  : `${command} has not changed anything yet. Closing stops it, and your answers are lost.`}
              </Text>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="ghost" onClick={onCancel}>
                {committing ? 'Keep running' : 'Keep answering'}
              </Button>
              <Button colorPalette="red" onClick={onConfirm}>
                {committing ? 'Stop' : 'Discard'}
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
