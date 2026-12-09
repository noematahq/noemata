import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { SourceDocument } from '../document/source_document.ts';
import type { AuthoredContext } from '../document/authored_context.ts';

interface OverrideDocumentOptions {
  /** Workspace path of the overlay file (e.g. `@frames/x/index.frame.overrides.json`). */
  path: string;
  /**
   * Workspace path of the file the overlay applies to (e.g.
   * `@frames/x/index.frame.json`). Local template refs (`#/block/name`) in the
   * overlay name templates of the merged document, so they are qualified with
   * this path.
   */
  basePath: string;
  /** The builders of the document the overlay applies to; see `DocumentDefinitionNode.cached`. */
  cached: CachedQuery;
}

/** A parsed `.overrides` overlay with template references resolved against its base file. */
export class OverrideDocument<T> extends SourceDocument<T> {
  /** See {@link OverrideDocumentOptions.basePath}. */
  basePath!: string;

  protected override get localTemplatesFileId(): string {
    return this.basePath;
  }

  protected static parseOverride<T, D extends OverrideDocument<T>>(
    text: string | Uint8Array,
    options: OverrideDocumentOptions,
  ): D {
    return super.parseSource<T, D>(text, options.cached, (doc) => {
      doc.path = options.path;
      doc.basePath = options.basePath;
    });
  }
}

/** The document class of the `.overrides` overlay of one file kind. */
export interface OverrideDocumentClass<T> {
  fromText(text: string | Uint8Array, options: OverrideDocumentOptions): OverrideDocument<T>;
}

/**
 * Creates the document class of the `.overrides` overlay of the file kind
 * whose root value `rootContext` describes. The class materializes the
 * overlay in that context, which covers the subset of properties an overlay
 * carries, and retains source locations for schema diagnostics. An overlay
 * builds no view nodes: the merged document builds the nodes of the view
 * entries the overlay changes.
 */
export function overrideDocument<T>(rootContext: AuthoredContext): OverrideDocumentClass<T> {
  return class extends OverrideDocument<T> {
    protected override readonly rootContext = rootContext;

    static fromText(text: string | Uint8Array, options: OverrideDocumentOptions) {
      return this.parseOverride<T, OverrideDocument<T>>(text, options);
    }
  };
}
