import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import type { FragmentSourceLocation, JSONSyntaxError } from '@noemata/cwd/json';
import type { StaleOverrideEntry } from '../override/stale_override_entry.ts';
import type { DocumentIssue } from '../store/frame_store_errors.ts';
import type { DocumentRefs } from '../templates/walk_use_refs.ts';
import type { DocumentKind, DocumentKindName, DocumentKinds } from './document_kinds.ts';
import type { DocumentSchemaCheck, SchemaValidator } from './document_schema_check.ts';
import type { SourceDocument, SourceLocatableDocument } from './source_document.ts';
import { indexMerge, survivingIssues } from './merged_fragments.ts';

const NO_STALE_ENTRIES: readonly StaleOverrideEntry[] = [];
const NO_NAMES: ReadonlySet<string> = new Set();

/**
 * One file of the workspace with its overlays applied: the merged value, the
 * definition node of the file kind, and the parsed source files. The store
 * builds one when it reads a file. A file without an overlay holds the value,
 * the definition node, the refs and the fragments of its one source.
 *
 * Source text and source locations stay in the sources. Each fragment is
 * traced to the file that authored it:
 *
 * - {@link getPointer} matches by fragment identity. A merge keeps the
 *   objects of its sources, so a fragment has its pointer in the map of one
 *   source. A fragment that a merge created has its pointer in the merged
 *   value.
 * - A lookup by pointer reads the sources from the last overlay to the base.
 *   An overlay's maps hold the paths it authored, and its value wins on a
 *   shared key. A container that a merge built from both files has no single
 *   source, and its location is the overlay's contribution.
 */
export class MergedDocument<K extends DocumentKindName = DocumentKindName>
  implements InternedHolder, SourceLocatableDocument
{
  /** Workspace path of the base file. An overlay does not change it. */
  readonly path: string;
  /** The parsed base file, and then each parsed overlay in the order it was applied. */
  readonly sources: readonly [SourceDocument<unknown>, ...SourceDocument<unknown>[]];
  /**
   * The merged value, as the files author it. Documents parse and merge
   * before schema validation, so the value may differ from its type.
   */
  readonly definition: DocumentKinds[K]['definition'];
  /**
   * The definition nodes of the document: the query definition node of each
   * fragment, and the entry and template nodes of the file kind. A merge
   * keeps the base's node of each value that the overlay leaves unchanged.
   */
  readonly definitionNode: DocumentKinds[K]['node'];
  /** The template files that the merged value references. */
  readonly refs: DocumentRefs;
  /**
   * The issues that the sources found while they materialized, for the values
   * that the merged value still holds. An issue of a value that a later
   * overlay replaces is dropped.
   */
  readonly materializationIssues: readonly DocumentIssue[];
  /**
   * Stale entries of the applied overlays, in apply order. Empty when no
   * applied overlay holds a stale entry.
   */
  readonly staleOverrideEntries: readonly StaleOverrideEntry[];
  readonly #kind: DocumentKind<K>;
  /**
   * A cache of the fragments of the document's value, filled when the
   * document is built. Key: the JSON pointer that the fragment's source file
   * authored it at, or its pointer in the merged value for a fragment that a
   * merge created. Bound: one entry per fragment of the value. Owner: this
   * document. A document without an overlay holds the map of its one source.
   */
  readonly #fragments: ReadonlyMap<string, object>;
  /**
   * A cache of the pointer of each fragment of the merged value, the reverse
   * of {@link #fragments}, filled when the document is built. Key: the
   * fragment object, held weakly. Bound: one entry per fragment of the value.
   * Owner: this document. `null` for a document without an overlay, whose one
   * source holds the pointers.
   */
  readonly #mergedPointers: WeakMap<object, string> | null;

  private constructor(
    kind: DocumentKind<K>,
    path: string,
    sources: readonly [SourceDocument<unknown>, ...SourceDocument<unknown>[]],
    definition: DocumentKinds[K]['definition'],
    definitionNode: DocumentKinds[K]['node'],
    refs: DocumentRefs,
    materializationIssues: readonly DocumentIssue[],
    fragments: ReadonlyMap<string, object>,
    mergedPointers: WeakMap<object, string> | null,
    staleOverrideEntries: readonly StaleOverrideEntry[],
  ) {
    this.#kind = kind;
    this.path = path;
    this.sources = sources;
    this.definition = definition;
    this.definitionNode = definitionNode;
    this.refs = refs;
    this.materializationIssues = materializationIssues;
    this.#fragments = fragments;
    this.#mergedPointers = mergedPointers;
    this.staleOverrideEntries = staleOverrideEntries;
  }

  /** Passes the definition node of the document and its source documents to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.definitionNode);
    for (const source of this.sources) {
      source.markInterned(mark);
    }
  }

  /**
   * Parses the text of the file of kind `kind` at the workspace path `path`.
   * `cached` are the cached builders of the interning table that holds the
   * query nodes of the document, which is the table of the frame store that
   * loads it; a module constant passes `q.cached`.
   */
  static fromText<K extends DocumentKindName>(
    kind: DocumentKind<K>,
    text: string | Uint8Array,
    { path, cached }: { path: string; cached: CachedQuery },
  ): MergedDocument<K> {
    const source = kind.parse(text, path, cached);
    return new MergedDocument(
      kind,
      path,
      [source],
      source.definition,
      source.definitionNode,
      source.refs,
      source.materializationIssues,
      source.getFragments(),
      null,
      NO_STALE_ENTRIES,
    );
  }

  /**
   * The document with `overlay` applied. `merged` is the value that the merge
   * rules of the file kind return for this document's value and the
   * overlay's, and `staleEntries` are the stale entries of the overlay. The
   * result builds its definition nodes from `merged` and keeps this
   * document's node of each value that `merged` takes unchanged.
   */
  withOverlay(
    overlay: SourceDocument<unknown>,
    merged: DocumentKinds[K]['definition'],
    staleEntries: readonly StaleOverrideEntry[],
  ): MergedDocument<K> {
    const refs: DocumentRefs = {
      templateFiles: new Set(),
      lazyTemplateFiles: new Set(),
      markdownTemplateUses: [],
      declarationUses: [],
    };
    const definitionNode = this.#kind.definitionNode(this.definitionNode.cached);
    const fragments = new Map<string, object>();
    const pointers = new WeakMap<object, string>();
    indexMerge(this, overlay, merged, refs, definitionNode, fragments, pointers);
    return new MergedDocument(
      this.#kind,
      this.path,
      [...this.sources, overlay],
      merged,
      definitionNode,
      refs,
      survivingIssues(this, overlay, merged),
      fragments,
      pointers,
      staleEntries.length === 0
        ? this.staleOverrideEntries
        : [...this.staleOverrideEntries, ...staleEntries],
    );
  }

  /** The `kind` of the definition node, which names the file kind of the document. */
  get kind(): K {
    return this.#kind.kind;
  }

  /** Whether the document's file is in a local directory. An overlay shares the locality of its base. */
  get local(): boolean {
    return isLocalPath(this.path);
  }

  /**
   * The names that the text of the base file declares more than once in the
   * map of named entries of the file kind. The parsed map keeps the last
   * value of each. Empty for a file kind without named entries.
   */
  get duplicateNames(): ReadonlySet<string> {
    const { entriesKey } = this.#kind;
    return entriesKey === null ? NO_NAMES : this.sources[0].duplicateKeys(`/${entriesKey}`);
  }

  /**
   * The structural validity and the source diagnostics of the merged value
   * under `validator`. The definition node keeps the result; see
   * `DocumentDefinitionNode.schemaCheck`.
   */
  schemaCheck(validator: SchemaValidator, compute: () => DocumentSchemaCheck): DocumentSchemaCheck {
    return this.definitionNode.schemaCheck(validator, compute);
  }

  getPointer(fragment: object): string | undefined {
    for (const source of this.sources) {
      const pointer = source.getPointer(fragment);
      if (pointer !== undefined) {
        return pointer;
      }
    }
    return this.#mergedPointers?.get(fragment);
  }

  getFragment(pointer: string): object | undefined {
    return this.#fragments.get(pointer);
  }

  /** Every fragment of the merged value by the pointer its source file authored it at. */
  getFragments(): ReadonlyMap<string, object> {
    return this.#fragments;
  }

  getLocation(pointer: string): FragmentSourceLocation | undefined {
    for (let index = this.sources.length - 1; index >= 0; index--) {
      const location = this.sources[index]!.getLocation(pointer);
      if (location !== undefined) {
        return location;
      }
    }
    return undefined;
  }

  formatSnippet(pointer: string, contextLines?: number, maxLines?: number): string | null {
    for (let index = this.sources.length - 1; index >= 0; index--) {
      const snippet = this.sources[index]!.formatSnippet(pointer, contextLines, maxLines);
      if (snippet !== null) {
        return snippet;
      }
    }
    return null;
  }

  /** The first parse error among the sources, base first, or `null` when each source is strict JSON. */
  syntaxError(): JSONSyntaxError | null {
    for (const source of this.sources) {
      const error = source.syntaxError();
      if (error !== null) {
        return error;
      }
    }
    return null;
  }

  /** The files that authored the fragments of this document: {@link sources}. */
  sourceDocuments(): readonly SourceLocatableDocument[] {
    return this.sources;
  }
}
