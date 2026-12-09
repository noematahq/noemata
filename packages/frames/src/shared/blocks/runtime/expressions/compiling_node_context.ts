import type { NodeTelemetryContext } from '@noemata/telemetry';

/**
 * Returns the telemetry context of the node that owns the hooks scope
 * `hooksId`. The trailing `/$…` segments of child scopes (memos, keyed and
 * branch scopes) are removed to recover the node id.
 */
export function compilingNodeContext(hooksId: string): NodeTelemetryContext {
  const nodeId = hooksId.replace(/(?:\/\$[^/]*)+$/, '');
  return { nodeId, nodeType: null, nodePath: () => nodeId };
}
