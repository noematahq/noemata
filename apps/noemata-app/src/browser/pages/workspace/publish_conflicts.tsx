import { Button, HStack, Icon, Stack, Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import { LuTriangleAlert } from 'react-icons/lu';
import { FileEditButton } from '../../components/file_change_list/file_edit_button.tsx';
import {
  FileChangeRow,
  FileChangeRowList,
} from '../../components/file_change_list/file_change_row.tsx';
import { FilePath } from '../../components/file_change_list/file_path.tsx';
import { BANNER_SURFACE_STYLES } from '../../components/banner/banner_surface.ts';
import { outlineRule, overlayRule } from '../../ui/rule.ts';
import { PublishConflictActions } from './publish_conflict_actions.tsx';
import { PublishSection } from './publish_section.tsx';
import { CONFLICT_KIND_LABELS } from './publish_labels.ts';
import { PublishSelectAll } from './publish_select_all.tsx';
import { PublishSelectCheckbox } from './publish_select_checkbox.tsx';
import type { ConflictSide, PublishConflict } from './publish_types.ts';
import { TINTED_BUTTON } from './tinted_button.ts';

/**
 * Lists paths changed in both the user's draft and the deployment. Each
 * conflict needs a side before publication. Expanding a row shows the
 * available versions for comparison. Checkboxes select conflicts for bulk
 * resolution, and the checkbox above the list selects every conflict.
 */
export function PublishConflicts({
  conflicts,
  open,
  onOpenChange,
  openPath,
  selected,
  resolving,
  renderDiff,
  onOpen,
  onSelect,
  onEdit,
  onResolve,
  disabled,
}: {
  conflicts: readonly PublishConflict[];
  /** Whether the list of conflicts is shown. The warning above it always is. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The path whose difference is shown, or `null` when none is. */
  openPath: string | null;
  /** The paths ticked for a bulk action. */
  selected: ReadonlySet<string>;
  /** The paths whose resolution is running. */
  /** The side being written for each path whose resolution is running. */
  resolving: ReadonlyMap<string, ConflictSide>;
  /** Renders the open row's difference. */
  renderDiff: (path: string) => ReactNode;
  /** Sets the path whose difference is shown, or `null` to show none. */
  onOpen: (path: string | null) => void;
  /** Ticks or unticks paths for a bulk action. */
  onSelect: (paths: readonly string[], checked: boolean) => void;
  /** Opens the file in the editor. */
  onEdit: (path: string) => void;
  onResolve: (paths: readonly string[], side: ConflictSide) => void;
  disabled: boolean;
}) {
  const summary = conflicts.length === 1 ? '1 conflict' : `${conflicts.length} conflicts`;
  const paths = conflicts.map((conflict) => conflict.path);
  const ticked = paths.filter((path) => selected.has(path));
  const running = ticked.some((path) => resolving.has(path));
  const bulk = (side: ConflictSide) =>
    ({
      size: 'xs',
      variant: 'plain',
      ...TINTED_BUTTON,
      disabled: disabled || ticked.length === 0 || running,
      loading: ticked.some((path) => resolving.get(path) === side),
    }) as const;
  return (
    <PublishSection
      title="Conflicts"
      count={conflicts.length}
      open={open}
      onOpenChange={onOpenChange}
      notice={{
        open: (
          <HStack
            role="note"
            gap="sm"
            paddingX="md"
            paddingY="sm"
            css={BANNER_SURFACE_STYLES.warning}
          >
            <Icon boxSize="4" flexShrink={0}>
              <LuTriangleAlert />
            </Icon>
            <Text fontWeight="semibold">{`${summary} must be resolved before you can publish`}</Text>
          </HStack>
        ),
        closed: (
          <HStack
            role="note"
            gap="xs"
            paddingX="sm"
            css={BANNER_SURFACE_STYLES.warning}
            textStyle="caption"
            fontWeight="semibold"
          >
            <Icon boxSize="3" flexShrink={0}>
              <LuTriangleAlert />
            </Icon>
            {`${summary} to resolve`}
          </HStack>
        ),
      }}
    >
      <Stack gap="none">
        <PublishSelectAll paths={paths} selected={selected} disabled={disabled} onSelect={onSelect}>
          <Button
            {...bulk('ours')}
            loadingText="Keeping mine…"
            onClick={() => onResolve(ticked, 'ours')}
          >
            {ticked.length === 0 ? 'Keep mine' : `Keep mine (${ticked.length})`}
          </Button>
          <Button
            {...bulk('theirs')}
            loadingText="Taking theirs…"
            onClick={() => onResolve(ticked, 'theirs')}
          >
            {ticked.length === 0 ? 'Take theirs' : `Take theirs (${ticked.length})`}
          </Button>
        </PublishSelectAll>
        {/* The last row's rule shares the frame edge, leaving one line at the list's bottom. */}
        <FileChangeRowList
          openPath={openPath}
          onOpen={onOpen}
          {...overlayRule(outlineRule('border'))}
        >
          {conflicts.map((conflict) => (
            <FileChangeRow
              key={conflict.path}
              path={conflict.path}
              open={conflict.path === openPath}
              size="md"
              depth={null}
              detail={renderDiff(conflict.path)}
              leading={
                <PublishSelectCheckbox
                  label={conflict.path}
                  paths={[conflict.path]}
                  selected={selected}
                  disabled={disabled}
                  onSelect={onSelect}
                />
              }
              header={
                <Stack gap="none" flex="1" minW="0" textAlign="start">
                  <FilePath path={conflict.path} />
                  <Text textStyle="caption">{CONFLICT_KIND_LABELS[conflict.kind]}</Text>
                </Stack>
              }
              actions={
                <>
                  {conflict.kind === 'deleted-locally-edited-remotely' ? null : (
                    <FileEditButton path={conflict.path} onEdit={onEdit} />
                  )}
                  <PublishConflictActions
                    path={conflict.path}
                    onResolve={(path, side) => onResolve([path], side)}
                    disabled={disabled}
                    resolving={resolving.get(conflict.path) ?? null}
                  />
                </>
              }
            />
          ))}
        </FileChangeRowList>
      </Stack>
    </PublishSection>
  );
}
