import { HStack, Spinner, Text } from '@chakra-ui/react';
import { useCallback } from 'react';
import { useClient } from '../../client/use_client.ts';
import { useLoaded } from '../../hooks/use_loaded.ts';
import { FileDiffView } from '../file_diff/file_diff_view.tsx';

/**
 * Loads and displays a draft file's versions from the start and end of a turn.
 * The caller must use a distinct `key` for each session, turn, and path.
 */
export function AgentFileDiff({
  sessionId,
  turn,
  path,
}: {
  sessionId: string;
  /** Position of the turn in its session, starting at 1. */
  turn: number;
  path: string;
}) {
  const client = useClient();
  const load = useCallback(
    async (signal: AbortSignal) => {
      const { data } = await client.post('/internal/agent/sessions/{sessionId}/file_versions', {
        path: { sessionId },
        json: { turn, path },
        signal,
      });
      return data;
    },
    [client, sessionId, turn, path],
  );
  const versions = useLoaded(load);

  if ('loading' in versions) {
    return (
      <HStack gap="sm" py="xs">
        <Spinner size="xs" color="fg.muted" />
      </HStack>
    );
  }
  if ('failed' in versions) {
    return (
      <Text textStyle="caption" color="fg.error">
        The file could not be shown. {versions.failed.message}
      </Text>
    );
  }
  return <FileDiffView path={path} {...versions.loaded} />;
}
