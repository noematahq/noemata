import { Button, Dialog, Portal, Text } from '@chakra-ui/react';

/**
 * Confirms replacing the selected draft files with their published versions.
 * Discarded draft versions cannot be restored. The dialog stays open with a
 * spinner on Discard while the discard runs.
 */
export function PublishDiscardDialog({
  paths,
  discarding,
  onDiscard,
  onCancel,
}: {
  /** The paths pending a discard, or `null` when the dialog is closed. */
  paths: readonly string[] | null;
  /** Whether the discard of `paths` is running. */
  discarding: boolean;
  /** Discards the pending paths. */
  onDiscard: (paths: readonly string[]) => void;
  onCancel: () => void;
}) {
  return (
    <Dialog.Root
      role="alertdialog"
      open={paths !== null}
      onOpenChange={(details) => {
        if (!details.open && !discarding) {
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
              <Dialog.Title>
                {paths?.length === 1 ? 'Discard this change?' : `Discard ${paths?.length} changes?`}
              </Dialog.Title>
            </Dialog.Header>
            <Dialog.Body>
              {paths?.length === 1 ? (
                <Text color="fg.muted">
                  <Text as="span" color="fg" fontWeight="medium">
                    {paths[0]!.split('/').pop()}
                  </Text>{' '}
                  returns to its published state. Your change is lost and cannot be restored.
                </Text>
              ) : (
                <Text color="fg.muted">
                  {paths?.length === undefined ? 'Every' : 'Each'} selected file returns to its
                  published state. Your changes are lost and cannot be restored.
                </Text>
              )}
            </Dialog.Body>
            <Dialog.Footer>
              <Button variant="ghost" disabled={discarding} onClick={onCancel}>
                Cancel
              </Button>
              <Button
                colorPalette="red"
                loading={discarding}
                loadingText="Discarding…"
                onClick={() => onDiscard(paths ?? [])}
              >
                Discard
              </Button>
            </Dialog.Footer>
          </Dialog.Content>
        </Dialog.Positioner>
      </Portal>
    </Dialog.Root>
  );
}
