/**
 * Where an authored node is defined in its source file. Carries the document
 * `path` so a consumer can open the *right* file (the node may live in an
 * embedded frame or a `*.templates.json`, not the host frame), and the 1-based
 * `line` within it when resolvable.
 *
 * Resolved by the engine from the render tree — see
 * {@link Engine.getNodeSourceLocation}, which walks a node's ancestors and the
 * documents it can be authored in. Consumed by inspect mode's "open in editor".
 */
export interface NodeSourceLocation {
  /** Workspace path of the document the node is authored in. */
  path: string;
  /** 1-based source line within that document, when resolvable. */
  line?: number;
  /** Authored source text around the location, for inline display (clipped by consumers). */
  snippet?: string;
  /** highlight.js language id for {@link snippet} (e.g. `json`, `sql`). */
  language?: string;
}
