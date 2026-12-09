import { Box, HStack, Spinner, Text } from '@chakra-ui/react';
import { useMemo } from 'react';
import { useWorkspaceDraft } from '../../pages/workspace/use_workspace_draft.ts';
import { useWorkspacePaths } from '../../pages/workspace/use_workspace_paths.ts';
import { WorkspaceTree } from '../../pages/workspace/workspace_tree.tsx';
import {
  highlightedFolders,
  workspaceMarksOf,
  workspaceTreeOf,
} from '../../pages/workspace/workspace_tree_nodes.ts';
import { useInstalledPacks } from '../../workspace/use_installed_packs.ts';

/**
 * The workspace's files as a tree in the editor panel. Changed and conflicted
 * files, and the folders above them, are highlighted. Until the user opens or
 * closes a folder (`expanded` is `null`), the folders above changes are open.
 */
export function FileBrowser({
  activePath,
  expanded,
  onExpandedChange,
  onOpen,
}: {
  activePath: string | null;
  expanded: readonly string[] | null;
  onExpandedChange: (expanded: readonly string[]) => void;
  onOpen: (path: string) => void;
}) {
  const paths = useWorkspacePaths();
  const { status, issues } = useWorkspaceDraft();
  const packs = useInstalledPacks();
  // Wait for draft status before building the tree so changed folders can start open.
  const root = useMemo(
    () =>
      paths === null || status === null || packs === null
        ? null
        : workspaceTreeOf(paths, status, packs),
    [packs, paths, status],
  );
  const marks = useMemo(() => workspaceMarksOf(status, issues), [issues, status]);
  const open = useMemo(
    () => expanded ?? (root === null ? [] : highlightedFolders(root, marks)),
    [expanded, marks, root],
  );
  return (
    <Box height="100%" overflowY="auto" padding="sm">
      {root === null ? (
        <HStack gap="sm" color="fg.muted" padding="sm" animationStyle="reveal">
          <Spinner boxSize="4" />
          <Text>Listing files…</Text>
        </HStack>
      ) : root.children?.length ? (
        <WorkspaceTree
          root={root}
          marks={marks}
          selected={activePath}
          expanded={open}
          onExpandedChange={onExpandedChange}
          onOpen={onOpen}
        />
      ) : (
        <Text color="fg.muted" padding="sm">
          The workspace has no files.
        </Text>
      )}
    </Box>
  );
}
