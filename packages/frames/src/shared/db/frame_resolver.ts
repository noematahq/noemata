import type { Observable } from 'rxjs';
import type { FileContents } from '@noemata/cwd/file_system';
import type { PageInstanceNode } from '../document/page_instance_node.ts';
import type { RouteDocument } from '../document/route_document.ts';
import type { WorkspaceCatalogs } from '../catalog/workspace_catalogs.ts';
import type { CommandRunner } from '../commands/command_runner.ts';
import type { ContextDocument, TemplateRegistry } from '../templates/template_registry.ts';
import type { FrameRuntime } from './frame_runtime.ts';

/**
 * The product of resolving a frame reference: the engine and the page
 * instance of the route. The page instance holds the params the page seeds
 * into its context (`params`), the render settings folded across the route's
 * frame chain (`settings`; `@block/frame` seeds `_timerange` from
 * `settings.default_timerange`), and whether a local file serves the route.
 */
export type PageRuntime = FrameRuntime<PageInstanceNode>;

/**
 * A resolved page runtime and the lease on the instance nodes it reads. The
 * holder disposes the lease when it stops reading the runtime: a mounted
 * `@block/frame` when it unmounts or adopts the runtime of a later
 * resolution, and a CLI render when the command ends. The node host that
 * resolved the runtime disposes its instance nodes only after every lease on
 * them is released.
 */
export interface PageRuntimeLease extends Disposable {
  /**
   * The runtime. A lease of a node host reads it from the host's cache entry,
   * so a lease that its holder keeps after the instance nodes were disposed
   * retains none of them, and the read then throws `NodeHostDisposedError`.
   */
  readonly runtime: PageRuntime;
}

/**
 * The product of resolving a route's page without a view: the document it
 * renders from and the templates its `@block/use` / `@expr/use` refs resolve
 * against.
 *
 * A section's document is the page that declares it, so the caller picks the
 * section out with `pageOf(document, section)` — which also keeps the section's
 * blocks resolving their source location back to the file they were authored
 * in.
 */
export interface PageResolution {
  document: RouteDocument;
  templateRegistry: TemplateRegistry;
}

/** Template files loaded outside the template closure of the rendered frame. */
export interface TemplateFilesResolution {
  /**
   * The requested template files and the template files they reference,
   * transitively.
   */
  contextDocuments: readonly ContextDocument[];
}

/**
 * Resolves a route (+ params) into a ready {@link FrameRuntime}.
 *
 * `@block/frame` reads this from context to load the frame it embeds. The
 * resolver returns a built runtime: its engine and the page instance of the
 * route.
 */
export interface FrameResolver {
  /**
   * Resolves the runtime of a route and opens a lease on it. The caller
   * disposes the lease when it stops reading the runtime.
   */
  resolve(routeId: string, params?: Record<string, string>): Promise<PageRuntimeLease>;

  /**
   * Resolve a route's page and template closure without resolving a view for
   * it — what `@block/outlet` needs for a section, which renders against the
   * view its page already compiled. Resolving a view here would compile that
   * view a second time and mint a second runtime, so the section's queries
   * would stop sharing its page's.
   */
  resolvePage(routeId: string): Promise<PageResolution>;

  /**
   * Reads a file from the workspace. Resolvers without a workspace omit this
   * method, including fixed test resolvers.
   */
  readFile?(path: string): Promise<FileContents>;

  /**
   * Loads template documents referenced by cells in the notebook at workspace
   * path `path`. Resolvers without a workspace omit this method and cannot
   * load additional template libraries for cells.
   */
  resolveNotebook?(path: string): Promise<TemplateFilesResolution>;

  /**
   * Loads the template file at workspace path `fileId` and the template files
   * it references, for `@block/use_lazy` and `@expr/use_lazy`. Resolvers
   * without a workspace omit this method.
   */
  resolveTemplateFile?(fileId: string): Promise<TemplateFilesResolution>;

  /**
   * The workspace's workflows, resources-file entries, and connectors.
   * A `PageRenderHost` and workflow hosts with a workspace provide this;
   * fixed runtimes without a workspace omit it.
   */
  catalogs?: WorkspaceCatalogs;

  /**
   * Runs commands for `@expr/command`. `null` in a workflow run, whose
   * executor has no command registry, and in frame tests, which render frames
   * to check them and run no commands.
   */
  commands: CommandRunner | null;

  /**
   * A never-erroring signal whose value changes whenever the route `routeId`
   * resolves to changes on disk (frame HMR): a document it renders, a frame it
   * references, or a templates file it pulls in. `@block/frame` folds it into
   * its resolve, so an edited frame re-resolves *in place* (the engine
   * reconciles; no remount). A resolver with no notion of revisions (a fixed
   * runtime — the dev frame page and tests) returns a constant (`of(0)`), so it
   * simply never ticks.
   */
  revision$(routeId: string): Observable<number>;

  /**
   * Emits the workspace paths whose contents changed in each update and never
   * errors. A resolver whose files never change, such as a fixed runtime or a
   * workflow run, returns `EMPTY`. A reader then completes after its first
   * read.
   */
  fileChanges$: Observable<ReadonlySet<string>>;
}

/**
 * The {@link FrameResolver.resolvePage} of a resolver that walks no route.
 * Unreachable rather than unimplemented: a page is resolved only for a route's
 * descent, and a surface holding a fixed runtime seeds none.
 */
export const noRouteResolvePage: FrameResolver['resolvePage'] = (routeId) => {
  throw new Error(`This resolver walks no route, so it cannot resolve the page at "${routeId}".`);
};
