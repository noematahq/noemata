import { Button, Dialog, Portal, Text } from '@chakra-ui/react';

export interface CloseConfirmDialogProps {
  /** Basename of the file pending close, or null when the dialog is closed. */
  fileName: string | null;
  onSave(): void;
  onDiscard(): void;
  onCancel(): void;
}

/**
 * Confirmation shown when closing a file with unsaved edits: save them, discard
 * them, or cancel the close. Clean files close without prompting.
 */
export function CloseConfirmDialog({
  fileName,
  onSave,
  onDiscard,
  onCancel,
}: CloseConfirmDialogProps) {
  return (
    <Dialog.Root
      role="alertdialog"
      open={fileName !== null}
      onOpenChange={(details) => {
        if (!details.open) {
          onCancel();
        }
      }}
      placement="center"
      motionPreset="scale"
    >
      <Portal>
        <Dialog.Backdrop />
        <Dialog.Positioner>
          <Dialog.Content>
            <Dialog.Header>
              <Dialog.Title>Save changes?</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Text color="fg.muted">
                <Text as="span" color="fg" fontWeight="medium">
                  {fileName}
                </Text>{' '}
                has unsaved changes. Save them before closing?
              </Text>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
              <Button variant="outline" onClick={onDiscard}>
                Discard
              </Button>
              <Button variant="primary" onClick={onSave}>
                Save
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
