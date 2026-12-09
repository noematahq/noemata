import { Badge, Box, Button, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import { useMemo, type ReactNode } from 'react';
import {
  LuCog,
  LuDatabase,
  LuFile,
  LuFileDiff,
  LuFiles,
  LuFolderTree,
  LuKeyRound,
  LuPackage,
  LuLayoutDashboard,
  LuPlug,
  LuUndo2,
  LuWorkflow,
} from 'react-icons/lu';
import type { ObjectKind } from '@noemata/frames/shared/catalog/object_keys.ts';
import { CHANGE_KIND_PALETTE } from '../../components/file_change_list/change_kind.ts';
import { IconSourceGlyph } from '../../components/icon_source/icon_source_glyph.tsx';
import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import {
  FileChangeRow,
  FileChangeRowList,
} from '../../components/file_change_list/file_change_row.tsx';
import { FileEditButton } from '../../components/file_change_list/file_edit_button.tsx';
import { FileDiffView } from '../../components/file_diff/file_diff_view.tsx';
import { IconButton } from '../../ui/icon_button.tsx';
import { edgeRule, outlineRule, overlayRule } from '../../ui/rule.ts';
import { treeContentStart } from '../../components/file_change_list/tree_indent.ts';
import { SelectableText } from '../../ui/selectable_text.tsx';
import { Tooltip } from '../../ui/tooltip.tsx';
import { PublishDetail, PublishDetailSection } from './publish_detail_section.tsx';
import { PublishSelectAll } from './publish_select_all.tsx';
import { PublishSelectCheckbox } from './publish_select_checkbox.tsx';
import type { ConflictSide, PublishChange } from './publish_types.ts';
import { PublishTreeRow } from './publish_tree_row.tsx';
import type { PackVersionChanges } from './use_pack_versions.ts';
import {
  openKeysOf,
  packTitleOf,
  publishTreeOf,
  type PublishFileRow,
  type PublishFrameNode,
  type PublishFramesOf,
  type PublishObjectRow,
  type PublishPackNode,
  type PublishTreeGroup,
  versionBadgeOf,
} from './publish_tree_nodes.ts';

/**
 * Renders changed files and definitions under their installed integration,
 * System, or Workspace files owner, then groups them by host frame. Top-level
 * rows start closed and show changed-file counts. Integration rows show pack
 * version changes when the draft changes a manifest.
 *
 * Pack-version files are discarded through the integration checkbox. Other
 * files have individual discard controls, and frame and group checkboxes
 * select their files.
 */
export function PublishTree({
  changes,
  objects,
  framesOf,
  packs,
  versions,
  expanded,
  onExpandedChange,
  openPath,
  selected,
  resolving,
  renderDiff,
  onOpen,
  onSelect,
  onEdit,
  onDiscard,
  disabled,
}: {
  changes: readonly PublishChange[];
  objects: readonly PublishObjectRow[];
  /** Returns the frames hosting a path. */
  framesOf: PublishFramesOf;
  /** The installed packs, which group the tree's top level. */
  packs: InstalledPacks;
  /** The version changes of the packs whose manifests the draft changes. */
  versions: PackVersionChanges;
  /** Whether each pack, frame, group, and object row is open. Rows without a value are closed. */
  expanded: ReadonlyMap<string, boolean>;
  onExpandedChange: (expanded: ReadonlyMap<string, boolean>) => void;
  /** Path of the file whose difference is shown, or `null` when none is selected. */
  openPath: string | null;
  /** The paths ticked for a bulk action. */
  selected: ReadonlySet<string>;
  /** The paths whose discard is running. */
  resolving: ReadonlyMap<string, ConflictSide>;
  /** Renders the open row's difference. */
  renderDiff: (path: string) => ReactNode;
  /** Sets the path whose difference is shown, or `null` to show none. */
  onOpen: (path: string | null) => void;
  /** Ticks or unticks paths for a bulk action. */
  onSelect: (paths: readonly string[], checked: boolean) => void;
  /** Opens the file in the editor. */
  onEdit: (path: string) => void;
  /** Asks to discard the changes to the paths. */
  onDiscard: (paths: readonly string[]) => void;
  /** Disables the discard action while a publication runs. */
  disabled: boolean;
}) {
  const tree = useMemo(
    () => publishTreeOf(changes, objects, framesOf, packs, versions),
    [changes, objects, framesOf, packs, versions],
  );
  const paths = changes.map((change) => change.path);
  const ticked = paths.filter((path) => selected.has(path));
  const changed = new Set(paths);
  const isOpen = (key: string) => expanded.get(key) ?? false;
  const toggle = (key: string) => onExpandedChange(new Map(expanded).set(key, !isOpen(key)));
  // Opening a file from "Changed by" also opens the rows around it.
  const open = (path: string | null) => {
    onOpen(path);
    const keys = path === null ? [] : openKeysOf(tree, path);
    if (keys.some((key) => !isOpen(key))) {
      onExpandedChange(new Map([...expanded, ...keys.map((key) => [key, true] as const)]));
    }
  };
  const checkbox = (label: string, groupPaths: readonly string[]) =>
    groupPaths.length === 0 ? null : (
      <PublishSelectCheckbox
        label={label}
        paths={groupPaths}
        selected={selected}
        disabled={disabled}
        onSelect={onSelect}
      />
    );

  const objectRows = (rows: readonly PublishObjectRow[], depth: number): ReactNode[] =>
    rows.flatMap((object) => {
      const key = `object:${object.ref}`;
      const opened = isOpen(key);
      return [
        <PublishTreeRow
          key={key}
          depth={depth}
          expanded={opened}
          onToggle={() => toggle(key)}
          leading={null}
        >
          <RowIcon icon={OBJECT_ICONS[object.objectKind]} />
          <SelectableText truncate title={object.ref}>
            {object.name}
          </SelectableText>
          <ChangeBadge kind={object.kind} />
        </PublishTreeRow>,
        ...(opened
          ? [
              <ObjectDetail
                key={`${key}#detail`}
                depth={depth}
                object={object}
                changed={changed}
                onOpen={open}
              />,
            ]
          : []),
      ];
    });

  const fileRows = (rows: readonly PublishFileRow[], depth: number): ReactNode[] =>
    rows.map(({ change, name, integration }) => (
      <FileChangeRow
        key={change.path}
        path={change.path}
        open={change.path === openPath}
        size="md"
        depth={depth}
        detail={renderDiff(change.path)}
        // An empty slot keeps the rows of a pack's version aligned with the rows that have a checkbox.
        leading={integration ? <Box boxSize="4" /> : checkbox(change.path, [change.path])}
        header={
          <>
            <RowIcon icon={<LuFile />} />
            <SelectableText truncate title={change.path}>
              {name}
            </SelectableText>
            <ChangeBadge kind={change.kind} />
          </>
        }
        actions={
          <ChangeActions
            change={change}
            discard={!integration}
            disabled={disabled}
            resolving={resolving.has(change.path)}
            onEdit={onEdit}
            onDiscard={onDiscard}
          />
        }
      />
    ));

  const groupRows = (group: PublishTreeGroup, frame: string, depth: number): ReactNode[] => {
    const { key, title, icon, count } =
      'objects' in group
        ? {
            key: group.objects.key,
            title: GROUP_TITLES[group.objects.kind],
            icon: OBJECT_ICONS[group.objects.kind],
            count: group.objects.rows.length,
          }
        : {
            key: group.files.key,
            title: 'Files',
            icon: <LuFiles />,
            count: group.files.rows.length,
          };
    const opened = isOpen(key);
    return [
      <PublishTreeRow
        key={key}
        depth={depth}
        expanded={opened}
        onToggle={() => toggle(key)}
        leading={
          'files' in group
            ? checkbox(
                `${title} of ${frame}`,
                group.files.rows.flatMap((row) => (row.integration ? [] : [row.change.path])),
              )
            : null
        }
      >
        <RowIcon icon={icon} />
        <Text truncate>{title}</Text>
        <Badge variant="outline" size="xs" flexShrink={0}>
          {count}
        </Badge>
      </PublishTreeRow>,
      ...(opened
        ? 'objects' in group
          ? objectRows(group.objects.rows, depth + 1)
          : fileRows(group.files.rows, depth + 1)
        : []),
    ];
  };

  const frameRows = (frame: PublishFrameNode, depth: number): ReactNode[] => {
    const opened = isOpen(frame.key);
    return [
      <PublishTreeRow
        key={frame.key}
        depth={depth}
        expanded={opened}
        onToggle={() => toggle(frame.key)}
        leading={checkbox(`the changes in ${frame.route ?? frame.name}`, frame.userPaths)}
      >
        <RowIcon icon={<LuLayoutDashboard />} />
        <Text truncate title={frame.route ?? undefined}>
          {frame.name}
        </Text>
      </PublishTreeRow>,
      ...(opened ? contentRows(frame, depth + 1) : []),
    ];
  };

  const packRows = (node: PublishPackNode): ReactNode[] => {
    const opened = isOpen(node.key);
    const { title, caption, icon, version } = packRowOf(node);
    const count = node.content.paths.length;
    return [
      <PublishTreeRow
        key={node.key}
        depth={0}
        expanded={opened}
        onToggle={() => toggle(node.key)}
        leading={checkbox(`the changes in ${title}`, node.content.paths)}
      >
        <RowIcon icon={icon} />
        <Text truncate fontWeight="medium">
          {title}
        </Text>
        {caption === null ? null : (
          <Text textStyle="caption" color="fg.subtle" truncate>
            {caption}
          </Text>
        )}
        {version === null ? null : (
          <Badge variant="subtle" colorPalette={version.palette} size="xs" flexShrink={0}>
            {version.label}
          </Badge>
        )}
        <Badge variant="outline" size="xs" flexShrink={0} marginStart="auto">
          {count === 1 ? '1 file' : `${count} files`}
        </Badge>
      </PublishTreeRow>,
      ...(opened ? contentRows(node.content, 1) : []),
    ];
  };

  const contentRows = (frame: PublishFrameNode, depth: number): ReactNode[] => [
    ...frame.groups.flatMap((group) => groupRows(group, frame.route ?? 'the workspace', depth)),
    ...frame.frames.flatMap((child) => frameRows(child, depth)),
  ];

  return (
    <Stack gap="none">
      <PublishSelectAll paths={paths} selected={selected} disabled={disabled} onSelect={onSelect}>
        <Button
          size="xs"
          variant="outline"
          disabled={disabled || ticked.length === 0}
          loading={ticked.some((path) => resolving.has(path))}
          loadingText="Discarding…"
          onClick={() => onDiscard(ticked)}
        >
          <LuUndo2 />
          {ticked.length === 0 ? 'Discard' : `Discard (${ticked.length})`}
        </Button>
      </PublishSelectAll>
      {/* The last row's rule shares the frame edge, leaving one line at the tree's bottom. */}
      <FileChangeRowList openPath={openPath} onOpen={open} {...overlayRule(outlineRule('border'))}>
        {tree.flatMap(packRows)}
      </FileChangeRowList>
    </Stack>
  );
}

const GROUP_TITLES: Readonly<Record<ObjectKind, string>> = {
  workflows: 'Workflows',
  resources: 'Resources',
  connectors: 'Connectors',
  secrets: 'Secrets',
};

const OBJECT_ICONS: Readonly<Record<ObjectKind, ReactNode>> = {
  workflows: <LuWorkflow />,
  resources: <LuDatabase />,
  connectors: <LuPlug />,
  secrets: <LuKeyRound />,
};

/**
 * The title, caption, icon, and version label of a top-level row. An
 * integration shows its pack folder as the caption when it has a title, and a
 * package icon when it has no icon.
 */
function packRowOf({ owner }: PublishPackNode): {
  title: string;
  caption: string | null;
  icon: ReactNode;
  /** The version change's label and colour palette, or `null` when the row has none. */
  version: { label: string; palette: string } | null;
} {
  if ('system' in owner) {
    return {
      title: 'System',
      caption: 'Noemata core and files outside @frames/',
      icon: <LuCog />,
      version: null,
    };
  }
  if ('workspace' in owner) {
    return { title: 'Workspace files', caption: null, icon: <LuFolderTree />, version: null };
  }
  const { pack, version } = owner.integration;
  return {
    title: packTitleOf(pack),
    caption: pack.title === null ? null : pack.dir,
    icon: pack.icon ? <IconSourceGlyph icon={pack.icon} fallback={<LuPackage />} /> : <LuPackage />,
    version: versionBadgeOf(version),
  };
}

function RowIcon({ icon }: { icon: ReactNode }) {
  return (
    <Icon boxSize="4" color="fg.muted" flexShrink={0}>
      {icon}
    </Icon>
  );
}

function ChangeBadge({ kind }: { kind: PublishChange['kind'] }) {
  return (
    <Badge colorPalette={CHANGE_KIND_PALETTE[kind]} variant="subtle" size="xs" flexShrink={0}>
      {kind}
    </Badge>
  );
}

function ChangeActions({
  change,
  discard,
  disabled,
  resolving,
  onEdit,
  onDiscard,
}: {
  change: PublishChange;
  /** Whether the row has its own discard action, which a file in a pack does not. */
  discard: boolean;
  disabled: boolean;
  resolving: boolean;
  onEdit: (path: string) => void;
  onDiscard: (paths: readonly string[]) => void;
}) {
  return (
    <>
      {change.kind === 'deleted' ? null : <FileEditButton path={change.path} onEdit={onEdit} />}
      {discard ? (
        <Tooltip content="Discard this change" openDelay={300}>
          <IconButton
            aria-label={`Discard changes to ${change.path}`}
            size="xs"
            variant="ghost"
            colorPalette="gray"
            color="fg.muted"
            // The row's own hover fill matches a ghost button's, which would
            // hide this button's hover; `barButton` gives it one that shows.
            layerStyle="barButton"
            disabled={disabled}
            loading={resolving}
            onClick={() => onDiscard([change.path])}
          >
            <LuUndo2 />
          </IconButton>
        </Tooltip>
      ) : null}
    </>
  );
}

/**
 * Shows the changed files that affect an object and, for a modified object,
 * the difference between its served and proposed materialized definitions.
 * The difference omits formatting and file layout. Host views appear as the
 * queries they borrow.
 */
function ObjectDetail({
  depth,
  object,
  changed,
  onOpen,
}: {
  depth: number;
  object: PublishObjectRow;
  /** The changed files in the tree. */
  changed: ReadonlySet<string>;
  onOpen: (path: string) => void;
}) {
  const paths = object.changed_by;
  return (
    // Aligns the detail with the object's row icon.
    <Box paddingStart={treeContentStart(depth + 1, 'md')} {...edgeRule('bottom', 'border')}>
      <PublishDetail>
        <PublishDetailSection
          title={paths.length === 0 ? 'No changed file affects this definition.' : 'Changed by'}
        >
          {paths.length === 0 ? null : (
            <Stack gap="xs">
              {paths.map((path) => (
                <HStack key={path} gap="sm">
                  <SelectableText minW="0" wordBreak="break-all">
                    {path}
                  </SelectableText>
                  <Tooltip content="Show the difference" openDelay={300}>
                    <IconButton
                      aria-label={`Show the difference of ${path}`}
                      size="2xs"
                      variant="ghost"
                      colorPalette="gray"
                      color="fg.muted"
                      disabled={!changed.has(path)}
                      onClick={() => onOpen(path)}
                    >
                      <LuFileDiff />
                    </IconButton>
                  </Tooltip>
                </HStack>
              ))}
            </Stack>
          )}
        </PublishDetailSection>
        {object.definitions === null ? null : (
          <PublishDetailSection title="Definition changes since the published version">
            <Box {...overlayRule(outlineRule('border'))}>
              <FileDiffView
                path={`${object.name}.json`}
                before={object.definitions.served}
                after={object.definitions.proposed}
              />
            </Box>
          </PublishDetailSection>
        )}
      </PublishDetail>
    </Box>
  );
}
