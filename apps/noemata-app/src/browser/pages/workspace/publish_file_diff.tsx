import { Box, Spinner, Text } from '@chakra-ui/react';
import { useCallback } from 'react';
import { useClient } from '../../client/use_client.ts';
import { useLoaded } from '../../hooks/use_loaded.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { FileDiffView } from '../../components/file_diff/file_diff_view.tsx';
import { outlineRule, overlayRule } from '../../ui/rule.ts';
import { PublishDetail, PublishDetailSection } from './publish_detail_section.tsx';
import { readFileVersions } from './read_file_versions.ts';

const CAPTIONS = {
  modified: 'Changes since the published version',
  added: 'New file. Nothing is published at this path yet.',
  deleted: 'The published version, which publishing removes',
} as const;

/**
 * Loads the saved draft file and the file at the latest revision, then shows
 * their difference. Unsaved editor changes are excluded. The caller must use
 * a distinct `key` for each path and hash combination because versions load
 * once after mount.
 */
export function PublishFileDiff({
  path,
  draftHash,
  revisionHash,
}: {
  path: string;
  /** The hash of the draft's file, or `null` when the draft has no file at the path. */
  draftHash: string | null;
  /** The hash of the revision's file, or `null` when the revision has no file at the path. */
  revisionHash: string | null;
}) {
  const client = useClient();
  const { workingDirectory } = useWorkspaceContext();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const [versions] = await readFileVersions(
        client,
        workingDirectory,
        [{ path, draft: draftHash, revision: revisionHash }],
        signal,
      );
      return versions;
    },
    [client, workingDirectory, path, draftHash, revisionHash],
  );
  const versions = useLoaded(load);

  const kind = revisionHash === null ? 'added' : draftHash === null ? 'deleted' : 'modified';
  // The title reserves space while the versions load; the diff grows when they arrive.
  return (
    <PublishDetail>
      <PublishDetailSection
        title={CAPTIONS[kind]}
        aside={'loading' in versions ? <Spinner size="xs" color="fg.muted" /> : null}
      >
        {'failed' in versions ? (
          <Text color="fg.error">The file could not be shown. {versions.failed.message}</Text>
        ) : null}
        {'loaded' in versions ? (
          <Box {...overlayRule(outlineRule('border'))}>
            <FileDiffView
              path={path}
              before={versions.loaded.published}
              after={versions.loaded.draft}
            />
          </Box>
        ) : null}
      </PublishDetailSection>
    </PublishDetail>
  );
}
