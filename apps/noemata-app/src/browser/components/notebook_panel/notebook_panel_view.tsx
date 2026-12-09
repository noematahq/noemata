import { Box, Button, Dialog, HStack, Icon, Input, Menu, Portal, Stack } from '@chakra-ui/react';
import { useState, type ReactNode } from 'react';
import { LuCirclePlus, LuEllipsisVertical, LuNotepadText, LuTrash2 } from 'react-icons/lu';
import { IconButton } from '../../ui/icon_button.tsx';
import { GradientIcon } from '../../ui/gradient_icon.tsx';
import { PanelHeader } from '../side_panel/panel_header.tsx';
import { NotebookPicker } from './notebook_picker.tsx';
import type { NotebookSummary } from './use_notebook_list.ts';

export interface NotebookPanelViewProps {
  title: string;
  onTitleChange(value: string): void;
  /** The body editor (the live Markdown notebook), supplied by the container. */
  children: ReactNode;
  /** Start a new draft. */
  onNew(): void;
  notebooks: readonly NotebookSummary[];
  listLoading: boolean;
  listError?: string;
  /** Called when the picker opens, to (re)load the list. */
  onOpenList(): void;
  /** Open a notebook from the picker by path. */
  onSelect(path: string): void;
  /** Delete every notebook. */
  onDeleteAll(): void;
  /** Close the notebook panel. */
  onClose(): void;
  /** Whether this is the last-focused panel — drives the header icon's gradient. */
  active?: boolean;
}

/**
 * Presentational notebook surface: a header (editable title, new, picker, and
 * a destructive "delete all") above the body editor, which the container passes
 * in as `children` (the engine-backed notebook). Only the delete-confirm is
 * local state here, so stories can drive every visual state with fixture props.
 */
export function NotebookPanelView({
  title,
  onTitleChange,
  children,
  onNew,
  notebooks,
  listLoading,
  listError,
  onOpenList,
  onSelect,
  onDeleteAll,
  onClose,
  active = false,
}: NotebookPanelViewProps) {
  const [confirmOpen, setConfirmOpen] = useState(false);

  return (
    <Stack height="100%" gap="none">
      <PanelHeader
        onClose={onClose}
        title={
          <HStack gap="sm" minW="0">
            <GradientIcon active={active}>
              <Icon size="sm" color="fg.muted">
                <LuNotepadText />
              </Icon>
            </GradientIcon>
            <Input
              value={title}
              onChange={(event) => onTitleChange(event.target.value)}
              placeholder="Untitled"
              variant="flushed"
              fontSize="sm"
              fontWeight="semibold"
              border="none"
              paddingX="none"
              paddingY="none"
              height="auto"
              minH="0"
              flex="1"
              minW="0"
              _focusVisible={{ outline: 'none' }}
              aria-label="Notebook title"
            />
          </HStack>
        }
        actions={
          <>
            <IconButton size="xs" aria-label="New notebook" onClick={onNew}>
              <LuCirclePlus />
            </IconButton>
            <NotebookPicker
              notebooks={notebooks}
              loading={listLoading}
              error={listError}
              onOpen={onOpenList}
              onSelect={onSelect}
            />
            <Menu.Root positioning={{ placement: 'bottom-end' }}>
              <Menu.Trigger asChild>
                <IconButton size="xs" aria-label="More actions">
                  <LuEllipsisVertical />
                </IconButton>
              </Menu.Trigger>
              <Portal>
                <Menu.Positioner>
                  <Menu.Content>
                    <Menu.Item
                      value="delete-all"
                      color="fg.error"
                      _hover={{ bg: 'bg.error', color: 'fg.error' }}
                      onClick={() => setConfirmOpen(true)}
                    >
                      <LuTrash2 />
                      Delete all notebooks
                    </Menu.Item>
                  </Menu.Content>
                </Menu.Positioner>
              </Portal>
            </Menu.Root>
          </>
        }
      />

      <Box flexGrow={1} minH={0} overflowY="auto" padding="xl">
        {children}
      </Box>

      <Dialog.Root
        role="alertdialog"
        open={confirmOpen}
        onOpenChange={(details) => setConfirmOpen(details.open)}
        placement="center"
        motionPreset="scale"
      >
        <Portal>
          <Dialog.Backdrop />
          <Dialog.Positioner>
            <Dialog.Content>
              <Dialog.Header>
                <Dialog.Title>Delete all notebooks?</Dialog.Title>
              </Dialog.Header>
              <Dialog.Body>
                This permanently deletes every notebook in this workspace. This cannot be undone.
              </Dialog.Body>
              <Dialog.Footer>
                <Button variant="ghost" onClick={() => setConfirmOpen(false)}>
                  Cancel
                </Button>
                <Button
                  colorPalette="red"
                  onClick={() => {
                    setConfirmOpen(false);
                    onDeleteAll();
                  }}
                >
                  Delete all
                </Button>
              </Dialog.Footer>
            </Dialog.Content>
          </Dialog.Positioner>
        </Portal>
      </Dialog.Root>
    </Stack>
  );
}
