import type { FileEntry } from '@noemata/cwd/file_system';

export interface FrameTree {
  /**
   * Routable frame/page/templates/markdown files (`FRAME_FILE_PATTERNS`), keyed
   * by workspace path. The enumeration universe: routes, catalog, dependency
   * closures all read this.
   */
  entries: Map<string, FileEntry>;
  /**
   * Overlay files — `.overrides` (`FILE_KIND_OVERLAY_PATTERNS`), keyed
   * by workspace path. Kept separate from {@link entries} so an overlay is never
   * enumerated as a standalone route, while its hash is still available for
   * dependency tracking (an overlay edit must bump the base frame's revision).
   */
  overlays: Map<string, FileEntry>;
  /**
   * Published pack manifests (`PACK_MANIFEST_PATTERN`), keyed by workspace
   * path. A manifest is never a route; {@link FrameStore.packOf} reads them.
   */
  packs: Map<string, FileEntry>;
}
