import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import type { FrameSettings } from '@noemata/frames-schema/document/frame_settings.ts';
import { pathToPageId } from '@noemata/frames-store/get_frame_paths.ts';
import { QueryObjectNode } from '@noemata/sql/query_object_node.ts';
import type { HostedNode, NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostDisposedError } from '@noemata/std/node_host_errors.ts';
import type { FrameInstanceNode } from '../db/frame_runtime.ts';
import type { FrameRuntimeRoute } from '../db/frame_runtime_route.ts';
import type { ContextDocument, TemplateRegistry } from '../templates/template_registry.ts';
import type { ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { DocumentDefinitionNode } from './document_definition_node.ts';
import type { RouteDocument } from './route_document.ts';

/**
 * The facts of one concrete route that a page instance holds, as the frame
 * store resolves them. They name no instance node.
 */
export interface PageRouteFacts<R extends FrameRuntimeRoute | null> {
  /**
   * The document the route renders: the page that serves it, or the frame at
   * its id when no page does. It holds the page's block tree, its templates
   * and its definition node.
   */
  readonly document: RouteDocument;
  /** The documents of the template closure of {@link document}. */
  readonly contextDocuments: readonly ContextDocument[];
  /**
   * The route's pattern, its concrete frame id, its host and its view source.
   * `null` for an instance that no store resolved for a route, such as the
   * one a standalone runtime builds for a notebook cell without a frame.
   */
  readonly route: R;
  /** The key that scopes the state of a render of the page. */
  readonly stateKey: string;
  /**
   * The params of the route: its path params and the query params that a
   * frame of its chain declares.
   */
  readonly params: Readonly<Record<string, string>>;
  /** The render settings of the route, folded across its frame chain and the page. */
  readonly settings: FrameSettings;
  /** Whether a file in a local directory serves the route. */
  readonly local: boolean;
  /**
   * The document id of the workspace page that the instance shows. `null`
   * when it shows none: a frame-served route, or an instance that no store
   * resolved for a route.
   */
  readonly pageId: string | null;
}

/** What a page instance is built from. */
export interface PageInstanceBody<R extends FrameRuntimeRoute | null> extends PageRouteFacts<R> {
  /** The view instance that the page's queries compile against. */
  readonly view: ViewInstanceNode;
}

/**
 * The page of one concrete route: the document it renders, the view instance
 * its queries compile against, and the facts of the route. A node host builds
 * one from the facts the frame store resolves for a route, and the frame
 * store builds none. A `PageRenderHost` keeps the instance in the route's
 * cache entry and disposes it with the entry.
 *
 * The engine, the window, the clock and the filters are inputs of a render
 * and not parts of the instance.
 */
export class PageInstanceNode<R extends FrameRuntimeRoute | null = FrameRuntimeRoute | null>
  extends QueryObjectNode<'page_instance', PageInstanceBody<R>>
  implements FrameInstanceNode, HostedNode
{
  /** See {@link templates}. */
  #templates: TemplateRegistry | undefined;
  #disposed = false;

  readonly host: NodeHost;

  constructor(body: PageInstanceBody<R>, host: NodeHost) {
    super('page_instance', body);
    this.host = host;
  }

  /**
   * Passes the document, the documents of the template sources and the view
   * instance to `mark`. The kept template registry holds authored data.
   */
  override markInterned(mark: InternedMark): void {
    const { document, contextDocuments, view } = this.body;
    document.markInterned(mark);
    for (const context of contextDocuments) {
      mark.value(context.document);
    }
    mark.node(view);
  }

  get disposed(): boolean {
    return this.#disposed;
  }

  /**
   * Releases the template registry. The owner that built {@link view} for the
   * instance disposes the view instance, because an instance without a route
   * reads the empty view instance that its host shares.
   */
  [Symbol.dispose](): void {
    this.#disposed = true;
    this.#templates = undefined;
  }

  /** See {@link PageInstanceBody.document}. */
  get document(): RouteDocument {
    return this.body.document;
  }

  /** The definition node of {@link document}. */
  get definition(): DocumentDefinitionNode {
    return this.body.document.definitionNode;
  }

  /** See {@link PageInstanceBody.view}. */
  get view(): ViewInstanceNode {
    return this.body.view;
  }

  /** See {@link PageInstanceBody.contextDocuments}. */
  get contextDocuments(): readonly ContextDocument[] {
    return this.body.contextDocuments;
  }

  /** See {@link PageInstanceBody.route}. */
  get route(): R {
    return this.body.route;
  }

  /** See {@link PageInstanceBody.stateKey}. */
  get stateKey(): string {
    return this.body.stateKey;
  }

  /** See {@link PageInstanceBody.params}. */
  get params(): Readonly<Record<string, string>> {
    return this.body.params;
  }

  /** See {@link PageInstanceBody.settings}. */
  get settings(): FrameSettings {
    return this.body.settings;
  }

  /** See {@link PageInstanceBody.local}. */
  get local(): boolean {
    return this.body.local;
  }

  /** See {@link PageInstanceBody.pageId}. */
  get pageId(): string | null {
    return this.body.pageId;
  }

  /**
   * The template registry of the page: the private templates of
   * {@link document} and the templates of {@link contextDocuments}, which
   * `build` creates on the first read (`createTemplateRegistry`).
   *
   * This is a kept value of one entry without a key, because the documents of
   * an instance do not change. The instance owns it and releases it at
   * disposal. Every `@block/frame` that renders the route reads the one
   * registry. Sharing it is safe because a `TemplateRegistry` has no method
   * that registers a template after it is built; a reader that loads further
   * template files gets a new registry from `TemplateRegistry.extend`.
   * @throws {NodeHostDisposedError} for a read that would build the registry
   *   of a disposed instance.
   */
  templates(
    build: (
      document: RouteDocument,
      contextDocuments: readonly ContextDocument[],
    ) => TemplateRegistry,
  ): TemplateRegistry {
    const kept = this.#templates;
    this.recordCall('templates', kept !== undefined);
    if (kept !== undefined) {
      return kept;
    }
    if (this.#disposed) {
      throw new NodeHostDisposedError('A page instance');
    }
    return (this.#templates = build(this.body.document, this.body.contextDocuments));
  }
}

/** The page ID of `document`, or `null` when `document` is a frame. */
export function pageIdOf(document: RouteDocument): string | null {
  return document.kind === 'page_definition' ? pathToPageId(document.path) : null;
}

const NO_PARAMS: Readonly<Record<string, string>> = Object.freeze({});
const NO_SETTINGS: FrameSettings = Object.freeze({});

/**
 * The page instance of a document that no store resolved a route for: a view
 * resolved outside a store, a notebook, or the standalone document. It has no
 * params, no settings and no page id.
 */
export function unresolvedPageInstance<R extends FrameRuntimeRoute | null>(
  body: {
    document: RouteDocument;
    view: ViewInstanceNode;
    contextDocuments: readonly ContextDocument[];
    route: R;
    stateKey: string;
  },
  host: NodeHost,
): PageInstanceNode<R> {
  return new PageInstanceNode(
    {
      document: body.document,
      view: body.view,
      contextDocuments: body.contextDocuments,
      route: body.route,
      stateKey: body.stateKey,
      params: NO_PARAMS,
      settings: NO_SETTINGS,
      local: body.document.local,
      pageId: null,
    },
    host,
  );
}
