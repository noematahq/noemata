/**
 * A `noemata screenshot --page` override file added to the render route's
 * workspace before its frame store resolves the page.
 *
 * An `overlay` applies after the workspace overlays to the target's
 * `*.page.json`. A `virtual` file supplies a complete `*.page.json` when the
 * target has a frame but no page.
 */
export type RenderPageOverride =
  { overlay: RenderPageOverrideFile } | { virtual: RenderPageOverrideFile };

export interface RenderPageOverrideFile {
  /** Workspace path of the overlay or virtual page. */
  path: string;
  /** The JSON text of the file. */
  text: string;
}
