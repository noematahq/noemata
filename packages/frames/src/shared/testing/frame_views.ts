import type { FrameDocumentResolver } from '../document/frame_document_resolver.ts';
import type { ViewNode } from '../view/model/view_node.ts';
import type { ViewDialect } from '../view/measure/view_dialect.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import {
  resolveViewNode,
  NO_HOSTED_RESOURCES,
  NO_INLINE_VIEWS,
  type InlineViews,
} from '../view/resolve/resolve_view_node.ts';
import { ImportWaits } from '../view/resolve/import_waits.ts';
import { TEST_NODE_HOST } from './test_node_host.ts';

/**
 * Builds views outside a frame store, for tests and benchmarks. Each frame
 * name is resolved and compiled once for this builder's lifetime. The views
 * read no resources files; `inlineViews` gives each frame document's inline
 * views, none by default. `TEST_NODE_HOST` owns the view nodes.
 */
export class FrameViews {
  readonly #resolve: FrameDocumentResolver;
  readonly #dialect: ViewDialect;
  readonly #frames = new Map<string, Promise<ViewNode>>();
  readonly #waits = new ImportWaits();
  readonly #inlineViews: (document: MergedDocument<'frame_definition'>) => InlineViews;

  constructor(
    resolve: FrameDocumentResolver,
    dialect: ViewDialect,
    inlineViews: (document: MergedDocument<'frame_definition'>) => InlineViews = () =>
      NO_INLINE_VIEWS,
  ) {
    this.#resolve = resolve;
    this.#dialect = dialect;
    this.#inlineViews = inlineViews;
  }

  /** The view of `document`, a frame no other frame of this builder imports. */
  view(document: MergedDocument<'frame_definition'>): Promise<ViewNode> {
    return resolveViewNode(
      document,
      (name) => this.frame(name),
      this.#dialect,
      { ...NO_HOSTED_RESOURCES, inlineViews: this.#inlineViews(document) },
      null,
      TEST_NODE_HOST,
    );
  }

  /** The view of the frame `name`. */
  frame(name: string): Promise<ViewNode> {
    let view = this.#frames.get(name);
    if (view === undefined) {
      view = this.#resolve(name).then((document) =>
        resolveViewNode(
          document,
          (imported) => this.#waits.wait(name, imported, () => this.frame(imported)),
          this.#dialect,
          { ...NO_HOSTED_RESOURCES, inlineViews: this.#inlineViews(document) },
          null,
          TEST_NODE_HOST,
        ),
      );
      this.#frames.set(name, view);
    }
    return view;
  }
}
