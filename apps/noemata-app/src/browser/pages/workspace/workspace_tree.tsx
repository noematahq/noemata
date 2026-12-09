import { Badge, createTreeCollection, HStack, Icon, Text, TreeView } from '@chakra-ui/react';
import { useMemo } from 'react';
import {
  LuChevronRight,
  LuCircleX,
  LuFile,
  LuFolder,
  LuFolderOpen,
  LuTriangleAlert,
} from 'react-icons/lu';
import { CHANGE_KIND_PALETTE } from '../../components/file_change_list/change_kind.ts';
import { IconSourceGlyph } from '../../components/icon_source/icon_source_glyph.tsx';
import type { WorkspaceNode, WorkspaceNodeMarks } from './workspace_tree_nodes.ts';

/**
 * Renders the workspace tree. A file row shows its change kind, conflict,
 * finding counts, and whether it is a local file. Selecting a file, or
 * clicking the selected file again, calls `onOpen` with its path.
 */
export function WorkspaceTree({
  root,
  marks,
  selected,
  expanded,
  onExpandedChange,
  onOpen,
}: {
  root: WorkspaceNode;
  marks: ReadonlyMap<string, WorkspaceNodeMarks>;
  /** The selected file's path, or `null` when no file is selected. */
  selected: string | null;
  /** The open folders. */
  expanded: readonly string[];
  onExpandedChange: (expanded: readonly string[]) => void;
  onOpen: (path: string) => void;
}) {
  const collection = useMemo(
    () =>
      createTreeCollection<WorkspaceNode>({
        rootNode: root,
        nodeToValue: (node) => node.value,
        nodeToString: (node) => node.label,
        nodeToChildren: (node) => node.children ?? [],
      }),
    [root],
  );
  return (
    <TreeView.Root
      collection={collection}
      size="sm"
      animationStyle="reveal"
      selectionMode="single"
      selectedValue={selected === null ? [] : [selected]}
      // Render folder entries only while the folder is expanded.
      lazyMount
      unmountOnExit
      expandedValue={[...expanded]}
      onExpandedChange={({ expandedValue }) => onExpandedChange(expandedValue)}
      onSelectionChange={({ selectedValue }) => {
        const path = selectedValue[0];
        const node = path === undefined ? undefined : collection.findNode(path);
        if (node !== undefined && !collection.isBranchNode(node)) {
          onOpen(node.value);
        }
      }}
    >
      <TreeView.Tree>
        <TreeView.Node<WorkspaceNode>
          indentGuide={<TreeView.BranchIndentGuide />}
          // Opened branches fade in. A closed branch is hidden, so it needs no exit.
          branchContentProps={{ _open: { animationStyle: 'reveal' } }}
          render={({ node, nodeState }) => {
            const mark = marks.get(node.value);
            const highlighted = mark?.highlighted ?? false;
            return nodeState.isBranch ? (
              <TreeView.BranchControl>
                <TreeView.BranchIndicator>
                  <LuChevronRight />
                </TreeView.BranchIndicator>
                <Icon color={highlighted ? 'fg' : 'fg.muted'}>
                  {folderIcon(node, nodeState.expanded)}
                </Icon>
                <TreeView.BranchText
                  color={highlighted ? 'fg' : 'fg.muted'}
                  fontWeight={highlighted ? 'medium' : undefined}
                >
                  {node.pack?.title ?? node.label}
                </TreeView.BranchText>
                {node.pack?.title ? (
                  <Text textStyle="caption" color="fg.subtle" flexShrink={0}>
                    {node.label}
                  </Text>
                ) : null}
              </TreeView.BranchControl>
            ) : (
              <TreeView.Item
                // A click on the selected file doesn't change the selection, so it opens the file here.
                onClick={() => {
                  if (node.value === selected) {
                    onOpen(node.value);
                  }
                }}
              >
                <Icon color={highlighted ? 'fg' : 'fg.muted'}>
                  <LuFile />
                </Icon>
                <TreeView.ItemText
                  color={highlighted ? 'fg' : 'fg.muted'}
                  fontWeight={highlighted ? 'medium' : undefined}
                  textDecoration={mark?.change === 'deleted' ? 'line-through' : undefined}
                >
                  {node.label}
                </TreeView.ItemText>
                {mark === undefined ? null : <FileMarks mark={mark} />}
              </TreeView.Item>
            );
          }}
        />
      </TreeView.Tree>
    </TreeView.Root>
  );
}

/** The pack's icon for a pack folder, otherwise an open or closed folder. */
function folderIcon(node: WorkspaceNode, expanded: boolean) {
  const folder = expanded ? <LuFolderOpen /> : <LuFolder />;
  return node.pack?.icon ? <IconSourceGlyph icon={node.pack.icon} fallback={folder} /> : folder;
}

function FileMarks({ mark }: { mark: WorkspaceNodeMarks }) {
  return (
    <HStack gap="xs" flexShrink={0}>
      {mark.errors > 0 ? (
        <HStack gap="2xs" color="fg.error" textStyle="caption" title="Errors">
          <Icon boxSize="3.5">
            <LuCircleX />
          </Icon>
          <Text>{mark.errors}</Text>
        </HStack>
      ) : null}
      {mark.warnings > 0 ? (
        <HStack gap="2xs" color="fg.warning" textStyle="caption" title="Warnings">
          <Icon boxSize="3.5">
            <LuTriangleAlert />
          </Icon>
          <Text>{mark.warnings}</Text>
        </HStack>
      ) : null}
      {mark.local ? (
        <Text textStyle="caption" color="fg.subtle">
          not published
        </Text>
      ) : null}
      {mark.conflict ? (
        <Badge colorPalette="orange" variant="subtle" size="xs">
          conflict
        </Badge>
      ) : null}
      {mark.change === null ? null : (
        <Badge colorPalette={CHANGE_KIND_PALETTE[mark.change]} variant="subtle" size="xs">
          {mark.change}
        </Badge>
      )}
    </HStack>
  );
}
