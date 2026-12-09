import { splitFrameId } from './frame_id.ts';
import type { RouteChainEntry } from './route_trie.ts';
import { inheritedHostId, parseDynamicSegment } from './route_segment.ts';

/** The frame and frame that host a workspace file. */
export interface FileFrame {
  /** ID of the frame whose view the file uses. */
  frameDocumentId: string;
  /** Route of the host, with its `{Name}` segments. */
  routeId: string;
  /** Matched path of the host, which keeps a concrete override's text. */
  matchedPath: string;
  /** Frame ID of the host, URL-encoded. */
  frameId: string;
}

/** Copies a route-trie host entry into a file host. */
export function toFileFrame(entry: RouteChainEntry): FileFrame {
  return {
    frameDocumentId: entry.frameDocumentId,
    routeId: entry.routeId,
    matchedPath: entry.matchedPath,
    frameId: entry.frameId,
  };
}

/**
 * The frame ID of `host`, or `null` when no frame hosts the file or
 * the host route has an unbound `{Name}` segment, as for a file hosted by
 * `services/{ServiceName}`.
 */
export function boundFrameId(host: FileFrame | null): string | null {
  if (host === null) {
    return null;
  }
  return hasUnboundSegment(host.frameId) ? null : host.frameId;
}

/**
 * Returns the frame ID that owns a file hosted by `host`: the route
 * above the `+` segment, or the host route when it has no `+` segment. For
 * example, `+/manage/resources` gives `''`, and `@clickhouse/+/detections`
 * gives `@clickhouse`. Returns `null` when no frame hosts the file.
 */
export function ownerFrameId(host: FileFrame | null): string | null {
  return host === null ? null : inheritedHostId(host.frameId);
}

/**
 * The owner of a file hosted by `host` as catalog rows report it: `''` when no
 * frame hosts the file, and `null` when the owner route has an unbound
 * `{Name}` segment, as for a file hosted by `services/{ServiceName}`.
 */
export function boundOwnerFrameId(host: FileFrame | null): string | null {
  const owner = ownerFrameId(host);
  if (owner === null) {
    return '';
  }
  return hasUnboundSegment(owner) ? null : owner;
}

function hasUnboundSegment(frameId: string): boolean {
  return splitFrameId(frameId).some((segment) => parseDynamicSegment(segment) !== null);
}
