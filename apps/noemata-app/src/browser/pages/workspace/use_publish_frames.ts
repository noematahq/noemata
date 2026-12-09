import { useEffect, useMemo, useState } from 'react';
import { fileFramesIn, routeTrieOf } from '@noemata/frames/shared/store/route_hosts.ts';
import type { RouteTrie } from '@noemata/frames/shared/store/route_trie.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import { ensureError } from '@noemata/std/error.ts';
import { useWorkspaceContext } from '../../workspace/use_workspace_context.ts';
import { NO_FRAMES, publishFramesOf, type PublishFrameLookup } from './publish_frames.ts';

/**
 * Returns the frame lookup of the publish page's tree. Kept paths are looked
 * up in the workspace's frame store. Deleted paths are looked up in the
 * listing of the deployment at `revision`, the revision the draft status
 * compares with, or `null` before the draft status is read. The lookup is
 * `loading` until that listing arrives. A deployment without revisions has no
 * deployment layer, and its deleted paths are looked up in the frame store.
 */
export function usePublishFrames(revision: string | null): PublishFrameLookup {
  const { frameStore, listRevision } = useWorkspaceContext();
  const [listed, setListed] = useState<
    ({ revision: string } & ({ trie: RouteTrie } | { error: Error })) | null
  >(null);
  const listedRevision = listed?.revision ?? null;
  useEffect(() => {
    if (listRevision === null || revision === null || listedRevision === revision) {
      return;
    }
    const controller = new AbortController();
    // Route trie errors become a failed lookup.
    listRevision(revision, controller.signal)
      .then((paths) => routeTrieOf(paths))
      .then(
        (trie) => setListed({ revision, trie }),
        (error: unknown) => {
          if (!isAbortError(error)) {
            setListed({ revision, error: ensureError(error) });
          }
        },
      );
    return () => controller.abort();
  }, [listRevision, listedRevision, revision]);
  const current = listed !== null && listed.revision === revision ? listed : null;
  return useMemo((): PublishFrameLookup => {
    const draft = (path: string) => frameStore.getFileFrames(path);
    if (listRevision === null) {
      return { ready: { framesOf: publishFramesOf(draft, draft) } };
    }
    if (current === null) {
      return { loading: {} };
    }
    if ('error' in current) {
      return {
        failed: { framesOf: publishFramesOf(draft, NO_FRAMES), message: current.error.message },
      };
    }
    const { trie } = current;
    return { ready: { framesOf: publishFramesOf(draft, (path) => fileFramesIn(trie, path)) } };
  }, [current, frameStore, listRevision]);
}
