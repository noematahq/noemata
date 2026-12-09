import { Box, Icon, Stack, Text } from '@chakra-ui/react';
import { useMemo, type ReactNode } from 'react';
import { LuCircleCheck } from 'react-icons/lu';
import type { InstalledPacks } from '../../workspace/use_installed_packs.ts';
import { PublishConflicts } from './publish_conflicts.tsx';
import { LOCAL_FILES_TITLE } from './publish_labels.ts';
import { PublishLocalFiles } from './publish_local_files.tsx';
import { PublishOutcomeBanner } from './publish_outcome_banner.tsx';
import { PublishSection, PublishSectionNote } from './publish_section.tsx';
import { PublishTree } from './publish_tree.tsx';
import type { PublishFrameLookup } from './publish_frames.ts';
import { publishObjectRowsOf } from './publish_tree_nodes.ts';
import { PublishUnresolved } from './publish_unresolved.tsx';
import type { PackVersionChanges } from './use_pack_versions.ts';
import type {
  ConflictSide,
  PublishChange,
  PublishConflict,
  PublishPhase,
  PublishObjects,
  PublishPlanned,
} from './publish_types.ts';
import { WORKSPACE_COLUMN } from './workspace_column.ts';
import { WorkspaceHeading } from './workspace_heading.tsx';

export interface PublishPageViewProps {
  changes: readonly PublishChange[];
  conflicts: readonly PublishConflict[];
  /** The workflows, resources, connectors, and secrets the publication changes. */
  objects: PublishPlanned<PublishObjects>;
  /** The draft's local files, which are never published. */
  local: readonly string[];
  /** The schema and online validations, shown in the Validation section. */
  validations: ReactNode;
  phase: PublishPhase;
  /** The path whose difference is shown under its row, or `null` when none is. */
  openPath: string | null;
  /** The paths ticked for a bulk action. */
  selected: ReadonlySet<string>;
  /** The paths whose discard or resolution is running. */
  resolving: ReadonlyMap<string, ConflictSide>;
  /** Whether each section is open, by title. A section absent here is open, except Local files. */
  sections: ReadonlyMap<string, boolean>;
  onSectionOpenChange: (title: string, open: boolean) => void;
  /** The lookup of the frames hosting each path, which group the Changes tree. */
  frames: PublishFrameLookup;
  /** The installed packs, which group the Changes tree by integration. */
  packs: InstalledPacks;
  /** The version changes of the packs whose manifests the draft changes. */
  versions: PackVersionChanges;
  /** Whether each pack, frame, group, or object row is open. Rows without a value are closed. */
  openRows: ReadonlyMap<string, boolean>;
  onOpenRowsChange: (rows: ReadonlyMap<string, boolean>) => void;
  /** Renders the difference shown under an open change or conflict. */
  renderDiff: (path: string) => ReactNode;
  /** Sets the path whose difference is shown, or `null` to show none. */
  onOpen: (path: string | null) => void;
  /** Ticks or unticks paths for a bulk action. */
  onSelect: (paths: readonly string[], checked: boolean) => void;
  /** Opens a file in the editor. */
  onEdit: (path: string) => void;
  /** Asks to discard the changes to the paths. */
  onDiscard: (paths: readonly string[]) => void;
  onResolve: (paths: readonly string[], side: ConflictSide) => void;
}

/**
 * The publish page: what the user's draft would change for everyone and what
 * blocks publishing it. `PublishBar`, which publishes the draft, is rendered
 * under this view by the page.
 */
export function PublishPageView(props: PublishPageViewProps) {
  const { changes, conflicts, objects, local, phase, selected, resolving } = props;
  const publishing = 'publishing' in phase;
  const pending = changes.length + conflicts.length;
  const sectionOpen = (title: string) => ({
    open: props.sections.get(title) ?? title !== LOCAL_FILES_TITLE,
    onOpenChange: (open: boolean) => props.onSectionOpenChange(title, open),
  });
  const sectionProps = (title: string) => ({ title, ...sectionOpen(title) });
  const objectRows = useMemo(
    () => ('ready' in objects ? publishObjectRowsOf(objects.ready) : []),
    [objects],
  );
  const deletes =
    changes.some((change) => change.kind === 'deleted') ||
    objectRows.some((object) => object.kind === 'deleted');
  const validation = (
    <PublishSection {...sectionProps('Validation')} count={null}>
      {props.validations}
    </PublishSection>
  );
  const localFiles =
    local.length > 0 ? (
      <PublishLocalFiles
        paths={local}
        open={sectionProps(LOCAL_FILES_TITLE).open}
        onOpenChange={sectionProps(LOCAL_FILES_TITLE).onOpenChange}
      />
    ) : null;

  return (
    <Box height="100%" overflowY="auto">
      <Stack gap="xl" paddingY="lg" {...WORKSPACE_COLUMN}>
        <WorkspaceHeading
          title="Publish"
          counts={{ changes: changes.length, conflicts: conflicts.length }}
        />
        <PublishOutcomeBanner phase={phase} />
        {pending === 0 ? (
          // Local files sits one section gap below the empty state, as it does below Changes.
          <Stack gap="sm">
            {validation}
            <EmptyState />
            {localFiles}
          </Stack>
        ) : (
          // Closed sections have an 8px gap; open sections add 16px below their content.
          <Stack gap="sm">
            {validation}
            {conflicts.length > 0 ? (
              <PublishConflicts
                {...sectionOpen('Conflicts')}
                conflicts={conflicts}
                openPath={props.openPath}
                selected={selected}
                resolving={resolving}
                renderDiff={props.renderDiff}
                onOpen={props.onOpen}
                onSelect={props.onSelect}
                onEdit={props.onEdit}
                onResolve={props.onResolve}
                disabled={publishing}
              />
            ) : null}
            <PublishSection
              {...sectionProps('Changes')}
              count={changes.length}
              busy={
                'loading' in props.frames
                  ? 'Listing the published frames'
                  : conflicts.length === 0 && 'loading' in objects
                    ? 'Checking definitions'
                    : null
              }
            >
              {/* Deleted paths are placed once the served revision is listed, so the tree waits for it. */}
              {'loading' in props.frames ? null : (
                <>
                  {conflicts.length > 0 ? (
                    <PublishSectionNote>
                      Resolve the conflicts to compare definitions.
                    </PublishSectionNote>
                  ) : 'loading' in objects ? null : 'failed' in objects ? (
                    <PublishSectionNote>
                      The changed definitions could not be read. {objects.failed.message}
                    </PublishSectionNote>
                  ) : (
                    <PublishUnresolved files={objects.ready.unresolved} />
                  )}
                  {'failed' in props.frames && deletes ? (
                    <PublishSectionNote>
                      Some deleted files could not be matched to their frames and are listed at the
                      top. {props.frames.failed.message}
                    </PublishSectionNote>
                  ) : null}
                  {changes.length === 0 && objectRows.length === 0 ? (
                    <PublishSectionNote>No file changes</PublishSectionNote>
                  ) : (
                    <PublishTree
                      changes={changes}
                      objects={objectRows}
                      framesOf={
                        'ready' in props.frames
                          ? props.frames.ready.framesOf
                          : props.frames.failed.framesOf
                      }
                      packs={props.packs}
                      versions={props.versions}
                      expanded={props.openRows}
                      onExpandedChange={props.onOpenRowsChange}
                      openPath={props.openPath}
                      selected={selected}
                      resolving={resolving}
                      renderDiff={props.renderDiff}
                      onOpen={props.onOpen}
                      onSelect={props.onSelect}
                      onEdit={props.onEdit}
                      onDiscard={props.onDiscard}
                      disabled={publishing}
                    />
                  )}
                </>
              )}
            </PublishSection>
            {localFiles}
          </Stack>
        )}
      </Stack>
    </Box>
  );
}

function EmptyState() {
  return (
    <Stack gap="sm" alignItems="center" paddingY="2xl" color="fg.muted" textAlign="center">
      <Icon boxSize="6" color="fg.success">
        <LuCircleCheck />
      </Icon>
      <Text>Nothing to publish. Everyone sees the same files you do.</Text>
    </Stack>
  );
}
