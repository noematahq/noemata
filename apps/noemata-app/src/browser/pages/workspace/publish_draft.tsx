import { Box, Flex } from '@chakra-ui/react';
import { useEffect, useMemo, useState } from 'react';
import { CommandRunFlyout } from '../../commands/run/command_run_flyout.tsx';
import { useFileEditorContext } from '../../components/editor_panel/use_file_editor_context.ts';
import { useInstalledPacks, type InstalledPacks } from '../../workspace/use_installed_packs.ts';
import { PublishBar } from './publish_bar.tsx';
import { blockedReasonOf } from './publish_blocked_reason.ts';
import { PublishDiscardDialog } from './publish_discard_dialog.tsx';
import { PublishFileDiff } from './publish_file_diff.tsx';
import { PublishPageView } from './publish_page_view.tsx';
import type { ConflictSide } from './publish_types.ts';
import { usePackVersionChanges } from './use_pack_versions.ts';
import { usePublishFrames } from './use_publish_frames.ts';
import { useWorkspaceDraft } from './use_workspace_draft.ts';
import { useWorkspaceView } from './use_workspace_view.ts';
import { WorkspaceValidations } from './workspace_validations.tsx';
import { WORKSPACE_COLUMN } from './workspace_column.ts';
import { WorkspaceHeading } from './workspace_heading.tsx';

/** Before the pack listing arrives, the Changes tree lists every change under Workspace files. */
const NO_PACKS: InstalledPacks = new Map();

/**
 * Shows the draft's changes, conflicts, and plans, and publishes the draft.
 * The validations and plans come from `WorkspaceDraftProvider`; this page
 * watches the plan while it is open.
 */
export function PublishDraft() {
  const draft = useWorkspaceDraft();
  const { openFile } = useFileEditorContext();
  const { status, entries, resolving, watchPlan, resolve } = draft;
  const {
    openPath,
    setOpenPath,
    openRows,
    setOpenRows,
    chosen,
    setChosen,
    sections,
    setSectionOpen,
  } = useWorkspaceView();
  const [discarding, setDiscarding] = useState<readonly string[] | null>(null);

  useEffect(() => watchPlan(), [watchPlan]);
  const frames = usePublishFrames(status?.revision.id ?? null);
  const packs = useInstalledPacks() ?? NO_PACKS;
  const versions = usePackVersionChanges(
    useMemo(() => [...(status?.changes ?? []), ...(status?.conflicts ?? [])], [status]),
  );

  // A path leaves the selection when a resolution or publication removes it from the draft.
  const selected = useMemo(
    () => new Set([...chosen].filter((path) => entries.has(path))),
    [chosen, entries],
  );

  if (status === null) {
    return (
      <Box paddingY="lg" {...WORKSPACE_COLUMN}>
        <WorkspaceHeading title="Publish" counts={null} />
      </Box>
    );
  }
  const publishing = 'publishing' in draft.phase;
  const resolveSelected = (paths: readonly string[], side: ConflictSide) => {
    setChosen((previous) => new Set([...previous].filter((path) => !paths.includes(path))));
    void resolve(paths, side);
  };
  const discard = async (paths: readonly string[]) => {
    await resolve(paths, 'theirs');
    setDiscarding(null);
    setChosen((previous) => new Set([...previous].filter((path) => !paths.includes(path))));
  };

  return (
    <Flex direction="column" height="100%" minH="0">
      <Box flex="1" minH="0">
        <PublishPageView
          changes={status.changes}
          conflicts={status.conflicts}
          objects={draft.objects}
          local={status.local}
          validations={<WorkspaceValidations />}
          phase={draft.phase}
          openPath={openPath}
          selected={selected}
          resolving={resolving}
          sections={sections}
          onSectionOpenChange={setSectionOpen}
          frames={frames}
          packs={packs}
          versions={versions}
          openRows={openRows}
          onOpenRowsChange={setOpenRows}
          renderDiff={(path) => {
            const entry = entries.get(path);
            return entry === undefined ? null : (
              <PublishFileDiff
                key={`${path}:${entry.draft}:${entry.revision}`}
                path={path}
                draftHash={entry.draft}
                revisionHash={entry.revision}
              />
            );
          }}
          onOpen={setOpenPath}
          onSelect={(paths, checked) =>
            setChosen((previous) => {
              const next = new Set(previous);
              for (const path of paths) {
                if (checked) {
                  next.add(path);
                } else {
                  next.delete(path);
                }
              }
              return next;
            })
          }
          onEdit={openFile}
          onDiscard={setDiscarding}
          onResolve={resolveSelected}
        />
      </Box>
      {status.changes.length > 0 ? (
        <PublishBar
          count={status.changes.length}
          onPublish={draft.publish}
          onDiscardAll={() => setDiscarding(status.changes.map((change) => change.path))}
          blocked={blockedReasonOf(status.conflicts.length, draft.schema, draft.online)}
          publishing={publishing}
          bump={status.required_version_bump}
        />
      ) : null}
      {draft.run === null ? null : (
        <CommandRunFlyout command="publish" run={draft.run} onClose={draft.closeRun} />
      )}
      <PublishDiscardDialog
        paths={discarding}
        discarding={discarding !== null && discarding.some((path) => resolving.has(path))}
        onCancel={() => setDiscarding(null)}
        onDiscard={(paths) => void discard(paths)}
      />
    </Flex>
  );
}
