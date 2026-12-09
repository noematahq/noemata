import { Button, Dialog, Portal, Text } from '@chakra-ui/react';

export interface DeleteSessionDialogProps {
  open: boolean;
  /** Title of the session to delete. */
  title: string;
  onDelete(): void;
  onCancel(): void;
}

/** Asks the user to confirm the deletion of a session. */
export function DeleteSessionDialog({ open, title, onDelete, onCancel }: DeleteSessionDialogProps) {
  return (
    <Dialog.Root
      role="alertdialog"
      open={open}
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
              <Dialog.Title>Delete conversation?</Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              <Text color="fg.muted">
                <Text as="span" color="fg" fontWeight="medium">
                  {title}
                </Text>{' '}
                will be deleted from Noemata and the agent’s session history.
              </Text>
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="ghost" onClick={onCancel}>
                Cancel
              </Button>
              <Button variant="primary" onClick={onDelete}>
                Delete
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
