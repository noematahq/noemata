import { useEffect, useState } from 'react';
import type { FrameNavNode } from '@noemata/frames/shared/store/frame_nav_tree.ts';
import {
  getLinkPlaceholders,
  resolveFrameLinkTarget,
} from '@noemata/frames/shared/store/link_target.ts';
import { encodeFrameIdSegments } from '@noemata/frames/shared/store/frame_id.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import { useWorkspaceContext } from '../../../workspace/use_workspace_context.ts';

export interface RouteFramesState {
  instances: Record<string, string>[];
  loading: boolean;
  failed: boolean;
}

interface Settled {
  /** The route, source, and bound parent scope this result answers. */
  requestKey: string;
  instances: Record<string, string>[];
  failed: boolean;
}

/**
 * The concrete instances of a parameterized frame, fetched on demand.
 *
 * This is the rail's only DB-touching lookup, so it runs strictly when
 * `enabled` — i.e. once the user expands that node — and aborts if they
 * collapse it or navigate away before it settles.
 *
 * `loading` is derived from "asked but not yet settled" rather than set when
 * the effect starts, so switching nodes never renders the previous node's
 * result against the new one — and a branch that is collapsed and reopened
 * shows what it already has instead of paying for the same query again.
 */
export function useRouteFrames(
  node: Pick<FrameNavNode, 'id' | 'sourceId'>,
  params: Record<string, string>,
  enabled: boolean,
): RouteFramesState {
  const { frameCatalog } = useWorkspaceContext();
  const [settled, setSettled] = useState<Settled | null>(null);
  const bound = Object.fromEntries(
    getLinkPlaceholders(node.id)
      .slice(0, -1)
      .flatMap((name) => (params[name] === undefined ? [] : [[name, params[name]]])),
  );
  const scopeId = encodeFrameIdSegments(resolveFrameLinkTarget(node.id, bound).segments);
  const { id: routeId, sourceId } = node;
  const requested = enabled ? JSON.stringify([routeId, sourceId, scopeId]) : null;

  useEffect(() => {
    if (requested === null || settled?.requestKey === requested) {
      return;
    }
    const controller = new AbortController();
    frameCatalog
      .instances(routeId, { sourceId, scopeId, signal: controller.signal })
      .then((instances) => {
        if (!controller.signal.aborted) {
          setSettled({ requestKey: requested, instances, failed: false });
        }
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted && !isAbortError(error)) {
          setSettled({ requestKey: requested, instances: [], failed: true });
        }
      });
    return () => controller.abort();
  }, [frameCatalog, requested, routeId, sourceId, scopeId, settled]);

  const current = settled?.requestKey === requested ? settled : null;
  return {
    instances: current?.instances ?? [],
    loading: requested !== null && current === null,
    failed: current?.failed ?? false,
  };
}
