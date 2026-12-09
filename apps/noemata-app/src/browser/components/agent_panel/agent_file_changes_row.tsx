import { Text, VStack } from '@chakra-ui/react';
import { useState } from 'react';
import { FileChangeList } from '../file_change_list/file_change_list.tsx';
import { FileEditButton } from '../file_change_list/file_edit_button.tsx';
import type { AgentFileChangesItem, FileDiffRenderer } from './agent_session_items.ts';

/**
 * Lists files changed during a turn. Selecting a row shows its difference.
 * The row's button opens the file in the editor when the file still exists.
 */
export function AgentFileChangesRow({
  item,
  renderFileDiff,
  onEditFile,
}: {
  item: AgentFileChangesItem;
  renderFileDiff: FileDiffRenderer;
  /** Opens the file at a path in the editor. */
  onEditFile: (path: string) => void;
}) {
  const [openPath, setOpenPath] = useState<string | null>(null);
  const count = item.files.length;
  return (
    <VStack align="stretch" gap="xs">
      <Text textStyle="caption" color="fg.subtle">
        Changed {count} file{count === 1 ? '' : 's'}
      </Text>
      <FileChangeList
        changes={item.files}
        size="sm"
        openPath={openPath}
        onOpen={setOpenPath}
        renderDiff={(file) => renderFileDiff(item.turn, file)}
        renderActions={(file) =>
          file.kind === 'deleted' ? null : <FileEditButton path={file.path} onEdit={onEditFile} />
        }
      />
    </VStack>
  );
}
