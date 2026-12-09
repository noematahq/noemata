import { parse as parseJsonc, type Node as JsoncNode } from 'jsonc-parser';
import type { InternedHolder, InternedMark } from '@noemata/sql/interned_mark.ts';
import { isLocalPath } from '@noemata/cwd/file_store/local_path';
import {
  copyAliasedPointers,
  escapePointerSegment,
  JSONDocument,
  type FragmentSourceLocation,
} from '@noemata/cwd/json';
import {
  isRelativeId,
  resolveIdInDirectory,
} from '@noemata/frames-store/resolve_workspace_path.ts';
import { resolveSecretPath } from '@noemata/frames-store/secret_path.ts';
import type { CachedQuery } from '@noemata/sql/query_node.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import type { DocumentIssue } from '../store/frame_store_errors.ts';
import {
  CONNECT_KEY,
  rewriteUseInput,
  TEMPLATE_USE_KEYS,
  templateUseSites,
  type DeclarationUseSite,
  type DocumentRefs,
  type TemplateUseSite,
} from '../templates/walk_use_refs.ts';
import {
  CATALOG_EXPRESSIONS,
  resolveCatalogPaths,
} from '../blocks/nodes/expressions/catalog/resolve_catalog_paths.ts';
import { replaceCellSources } from '../blocks/nodes/blocks/md/markdown_cells.ts';
import { duplicatePropertyKeys } from './duplicate_property_keys.ts';
import {
  AUTHORED_FILE_FIELDS,
  resolveAuthoredFileField,
  resolveAuthoredFilePath,
} from './authored_file_fields.ts';
import { fragmentKind } from './fragment_types.ts';
import { indexDocumentValue } from './fragment_analysis.ts';
import { DocumentDefinitionNode } from './document_definition_node.ts';
import {
  dataContext,
  isDataPosition,
  nodeRole,
  unknownContext,
  valueContext,
  type AuthoredContext,
  type AuthoredNodeView,
  type AuthoredRole,
  type MaterializationServices,
} from './authored_context.ts';
import { resolveBlockFrameReferences } from './frame_reference_materialization.ts';
import type { DocumentSchemaCheck, SchemaValidator } from './document_schema_check.ts';
// Registers the input contexts of the fragment types whose input is not a generic value.
import './fragment_input_contexts.ts';

/**
 * The subset of a fragment-bearing document needed to resolve an authored
 * node back to its source: the file's workspace `path`, plus the
 * pointer/location lookups. Lets a consumer resolve a node's `{ path, line }`
 * without depending on a concrete document subclass — used to resolve a
 * template-sourced fragment against its originating document.
 */
export interface SourceLocatableDocument {
  /** Workspace path of the source file (e.g. `@frames/shared.templates.json`). */
  readonly path: string;
  /** The definition nodes the document built: those of its query fragments, entries and templates. */
  readonly definitionNode: DocumentDefinitionNode;
  /** Look up the JSON pointer for a fragment object reference. */
  getPointer(fragment: object): string | undefined;
  /** Look up the authored fragment for a pointer — the reverse of {@link getPointer}. */
  getFragment(pointer: string): object | undefined;
  /** Look up the source location (offset/line/column) for a pointer. */
  getLocation(pointer: string): FragmentSourceLocation | undefined;
  /** Render a source snippet around a pointer, for error/inspection reporting. */
  formatSnippet(pointer: string, contextLines?: number, maxLines?: number): string | null;
  /**
   * The documents that authored this document's fragments, for source
   * resolution. A parsed file returns itself. A `MergedDocument` returns its
   * parsed source files, so a fragment resolves to the file (and `path`) that
   * authored it.
   */
  sourceDocuments(): readonly SourceLocatableDocument[];
}

const EMPTY_KEYS: ReadonlySet<string> = new Set();

/**
 * JSONDocument extended with frames-domain behavior that runs in a
 * single materialize pass:
 *
 * 1. **Fragment-key tracking.** Objects whose single property key is a
 *    `@block/`, `@element/`, or `@expr/` fragment are registered in
 *    {@link fragmentToPointer} / {@link pointerToFragment} so runtime
 *    errors can be attributed to source pointers.
 * 2. **Authored path resolution.** Outside data positions, template uses,
 *    connector calls, secrets, file inputs, catalog paths, Markdown cells, and
 *    link targets resolve against {@link path}. Template file ids are
 *    collected into {@link refs}.
 * 3. **Authored contexts.** {@link rootContext} decides what each child of
 *    the root expects, and each context decides for its own children, before
 *    the parser descends into them. The role of the position every fragment
 *    fills is recorded by the fragment's pointer; see {@link getFragmentRole}.
 *    A context's `materialized` hook runs in {@link onObjectMaterialized}
 *    after its children and before subtree indexing.
 * 4. **Definition nodes.** {@link definitionNode} builds the query definition
 *    node of each fragment whose compiler runs a query, and the entry and
 *    template nodes of the root value once the root is materialized.
 */
export class SourceDocument<T>
  extends JSONDocument<T>
  implements SourceLocatableDocument, InternedHolder
{
  /**
   * Workspace path of the source file (e.g. `@frames/services/index.frame.json`).
   * Always a real workspace path: every {@link SourceDocument} subclass factory
   * (a `documentKind`, an override document class) requires one and assigns
   * it here before materialize runs, so no `''` sentinel and no path-less state
   * exists for consumers to guard against.
   */
  path!: string;

  /**
   * The parsed value of the file, as its author wrote it. A document parses
   * before schema validation, so the value may differ from its type.
   */
  get definition(): T {
    return this.document;
  }

  /**
   * File used to qualify local template refs (`#/block/name`). The default is
   * this document's path. A document without its own templates can return
   * `null` to leave local refs unchanged.
   */
  protected get localTemplatesFileId(): string | null {
    return this.path;
  }

  /** The context of the document's root value. Subclasses set the context of their file kind. */
  protected readonly rootContext: AuthoredContext = unknownContext;
  #activeContext: AuthoredContext = unknownContext;
  /** Roles that differ from the kind a fragment's key names. Most fragments have no entry. */
  readonly #fragmentRoles = new Map<string, AuthoredRole>();

  /** Whether the document's file is in a local directory. An overlay shares the locality of its base. */
  get local(): boolean {
    return isLocalPath(this.path);
  }

  readonly refs: DocumentRefs = {
    templateFiles: new Set(),
    lazyTemplateFiles: new Set(),
    markdownTemplateUses: [],
    declarationUses: [],
  };

  protected readonly fragmentToPointer = new WeakMap<object, string>();
  protected readonly pointerToFragment = new Map<string, object>();

  readonly #materializationIssues: DocumentIssue[] = [];

  /** Issues found while materializing the document. */
  get materializationIssues(): readonly DocumentIssue[] {
    return this.#materializationIssues;
  }

  readonly #duplicateKeys = new Map<string, Set<string>>();

  /** Whether {@link duplicateKeys} records the keys of the object at `pointer`. */
  protected tracksDuplicateKeys(_pointer: string): boolean {
    return false;
  }

  /**
   * Keys that the object at `pointer` declares more than once in the source
   * text. The parsed object keeps only the last value for each of these keys.
   * Empty for pointers that {@link tracksDuplicateKeys} does not select.
   */
  duplicateKeys(pointer: string): ReadonlySet<string> {
    return this.#duplicateKeys.get(pointer) ?? EMPTY_KEYS;
  }

  #recordDuplicateKey(pointer: string, key: string): void {
    let keys = this.#duplicateKeys.get(pointer);
    if (keys === undefined) {
      keys = new Set();
      this.#duplicateKeys.set(pointer, keys);
    }
    keys.add(key);
  }

  /** Look up the JSON pointer for a fragment object reference. */
  getPointer(fragment: object): string | undefined {
    return this.fragmentToPointer.get(fragment);
  }

  /**
   * The definition nodes of this document: the query definition node of each
   * fragment whose compiler runs a query, and the entry and template nodes of
   * its file kind. The document builds the nodes while it parses. A
   * `MergedDocument` holds the nodes of its sources and builds the nodes of
   * what an overlay changes. {@link parseSource} assigns the node before
   * materialize runs.
   */
  definitionNode!: DocumentDefinitionNode;

  /** Passes the definition node of the document to `mark`. */
  markInterned(mark: InternedMark): void {
    mark.node(this.definitionNode);
  }

  /**
   * A new, empty definition node of the class of this document's file kind,
   * which builds with `cached`; see `DocumentDefinitionNode.cached`.
   */
  protected createDefinitionNode(cached: CachedQuery | null): DocumentDefinitionNode {
    return new DocumentDefinitionNode('document_definition', cached);
  }

  /**
   * Parses `text` as a document of the calling class. `prepare` assigns the
   * fields that materialize reads, such as {@link path}. `cached` are the
   * builders of the definition node; see `DocumentDefinitionNode.cached`.
   */
  protected static parseSource<T, D extends SourceDocument<T>>(
    text: string | Uint8Array,
    cached: CachedQuery | null,
    prepare: (document: D) => void,
  ): D {
    return super._fromText<T, D>(text, (document) => {
      prepare(document);
      document.definitionNode = document.createDefinitionNode(cached);
    });
  }

  /** Builds the query definition node of `fragment`, a fragment `{ [key]: input }` that this document parsed. */
  protected defineQuery(key: string, fragment: Readonly<Record<string, unknown>>): void {
    this.definitionNode.define(key, fragment);
  }

  /**
   * This document's authoring sources for source resolution: itself. A
   * `MergedDocument` returns its parsed source files (see
   * {@link SourceLocatableDocument.sourceDocuments}).
   */
  sourceDocuments(): readonly SourceLocatableDocument[] {
    return [this];
  }

  /** Look up the fragment object materialized at `pointer`. */
  getFragment(pointer: string): object | undefined {
    return this.pointerToFragment.get(pointer);
  }

  /**
   * What the position of the fragment at `pointer` expects of it: a node of
   * the kind its key names, an expression in operator position, authored data,
   * or `unknown` where no context describes the position. Absent for pointers
   * that hold no fragment.
   */
  getFragmentRole(pointer: string): AuthoredRole | undefined {
    const role = this.#fragmentRoles.get(pointer);
    if (role !== undefined) {
      return role;
    }
    const fragment = this.pointerToFragment.get(pointer);
    return fragment === undefined ? undefined : nodeRole(Object.keys(fragment)[0]!);
  }

  /**
   * Computes structural validity and source diagnostics once per validator.
   * The definition node keeps the result; see `DocumentDefinitionNode.schemaCheck`.
   */
  schemaCheck(validator: SchemaValidator, compute: () => DocumentSchemaCheck): DocumentSchemaCheck {
    return this.definitionNode.schemaCheck(validator, compute);
  }

  /**
   * Every materialized fragment keyed by its JSON pointer — the bulk view of
   * {@link getFragment}. Single-key `@block/`/`@element/`/`@expr/` objects
   * only, collected during the materialize walk, so consumers (e.g. link
   * validation) can iterate fragments without re-walking the document.
   */
  // TODO(fragments-by-key): add a `getFragments(key)` form that returns only
  // fragments whose single key matches (e.g. `getFragments('@block/link')`),
  // so callers like `validateFrameLinks` select by type instead of iterating
  // every fragment and filtering on `key in fragment`. Index by fragment key
  // at materialize time (alongside `pointerToFragment`) to keep it O(matches).
  getFragments(): ReadonlyMap<string, object> {
    return this.pointerToFragment;
  }

  override dispose(): void {
    if (this.disposed) {
      return;
    }
    super.dispose();
    this.pointerToFragment.clear();
    this.#fragmentRoles.clear();
  }

  /**
   * Resolves a connector call's ref against this document; a bare `#name`
   * names an entry of this file. Connectors files are pinned by the workflow
   * store, not loaded as template sources, so the file is not collected.
   */
  private rewriteConnectorCall(value: unknown): unknown {
    return rewriteUseInput(value, new Set(), this.path, this.path);
  }

  protected override onObjectMaterialized(
    obj: Record<string, unknown>,
    node: JsoncNode,
    pointer: string,
  ): void {
    if (this.tracksDuplicateKeys(pointer)) {
      for (const key of duplicatePropertyKeys(node)) {
        this.#recordDuplicateKey(pointer, key);
      }
    }
    this.#activeContext.materialized?.(obj, this.materializationServices(pointer));
    if (!isDataPosition(this.#activeContext)) {
      this.resolveAuthoredReferences(obj, pointer);
    }

    const properties = node.children ?? [];
    const fragmentKey = getFragmentKey(properties);
    if (fragmentKey === null) {
      this.registerShorthandChildren(obj, pointer);
    } else {
      this.registerFragment(obj, pointer);
      this.recordFragmentRole(fragmentKey, pointer);
      this.defineQuery(fragmentKey, obj);
    }
  }

  /**
   * Resolves the template uses, connector calls, secret and file paths, catalog
   * paths, Markdown cells, and link targets that the fragments of `obj` author
   * against this document.
   */
  private resolveAuthoredReferences(obj: Record<string, unknown>, pointer: string): void {
    for (const { key, lazy } of TEMPLATE_USE_KEYS) {
      if (key in obj) {
        obj[key] = rewriteUseInput(
          obj[key],
          (lazy ? this.refs.lazyTemplateFiles : this.refs.templateFiles) as Set<string>,
          this.path,
          this.localTemplatesFileId,
        );
      }
    }
    if (CONNECT_KEY in obj) {
      obj[CONNECT_KEY] = this.rewriteConnectorCall(obj[CONNECT_KEY]);
    }
    if (typeof obj['@expr/secret'] === 'string') {
      obj['@expr/secret'] = resolveSecretPath(obj['@expr/secret'], this.path);
    }

    for (const [key, fileOf] of Object.entries(AUTHORED_FILE_FIELDS)) {
      if (key in obj) {
        obj[key] = resolveAuthoredFileField(fileOf, obj[key], this.path);
      }
    }
    for (const key of CATALOG_EXPRESSIONS) {
      if (key in obj) {
        resolveCatalogPaths(obj[key], this.path);
      }
    }
    if ('@block/md' in obj) {
      obj['@block/md'] = this.resolveMarkdownInput(
        obj['@block/md'],
        `${pointer}/${escapePointerSegment('@block/md')}`,
      );
    }
    resolveBlockFrameReferences(obj, pointer, {
      route: (id, site) => this.resolveRelativeId(id, site),
      path: (path) => resolveAuthoredFilePath(path, this.path),
    });
  }

  /** The services a context's `materialized` hook receives for the object at `pointer`. */
  private materializationServices(pointer: string): MaterializationServices {
    return {
      pointer,
      rewriteUse: (value) =>
        rewriteUseInput(
          value,
          this.refs.templateFiles as Set<string>,
          this.path,
          this.localTemplatesFileId,
        ),
      resolveDeclaredUse: (declaration, kind, lazy) => {
        declaration.use = rewriteUseInput(
          declaration.use,
          (lazy ? this.refs.lazyTemplateFiles : this.refs.templateFiles) as Set<string>,
          this.path,
          this.localTemplatesFileId,
        );
        (this.refs.declarationUses as DeclarationUseSite[]).push({
          kind,
          pointer: `${pointer}/use`,
          lazy,
        });
      },
      rewriteConnect: (value) => this.rewriteConnectorCall(value),
      registerFragment: (fragment, site) => this.registerFragment(fragment, site),
      resolveRelativeId: (id, site) => this.resolveRelativeId(id, site),
      resolveMarkdown: (text, site) => this.resolveMarkdownCells(text, site),
      reportIssue: (issue) => this.#materializationIssues.push(issue),
      aliasPointer: (source, alias) => this.aliasPointer(source, alias),
    };
  }

  /**
   * Resolves the relative references in the `block` cells of a literal
   * `@block/md` text against this document, and adds the template files they
   * reference to {@link refs}. Text computed by an expression stays unchanged.
   * `pointer` names the `@block/md` input.
   */
  private resolveMarkdownInput(input: unknown, pointer: string): unknown {
    if (typeof input === 'string') {
      return this.resolveMarkdownCells(input, pointer);
    }
    if (isPlainObject(input) && typeof input.text === 'string') {
      input.text = this.resolveMarkdownCells(input.text, `${pointer}/text`);
    }
    return input;
  }

  /**
   * Rewrites each `block` cell whose relative references resolve to other
   * paths, and records the cell's template uses at `pointer`, the pointer of
   * the Markdown text. Cells that are not valid JSON stay as authored, and
   * report their error where they render.
   */
  private resolveMarkdownCells(text: string, pointer: string): string {
    return replaceCellSources(text, (cell) => {
      if (cell.lang !== 'block') {
        return null;
      }
      let document: NotebookCellDocument;
      try {
        document = NotebookCellDocument.fromText(cell.source, {
          path: this.path,
          localTemplatesFileId: this.localTemplatesFileId,
        });
      } catch {
        return null;
      }
      if (document.syntaxError() !== null) {
        return null;
      }
      for (const file of document.refs.templateFiles) {
        (this.refs.templateFiles as Set<string>).add(file);
      }
      for (const file of document.refs.lazyTemplateFiles) {
        (this.refs.lazyTemplateFiles as Set<string>).add(file);
      }
      // Uses in Markdown nested in the cell are reported at this text too.
      for (const site of [
        ...templateUseSites(document.document),
        ...document.refs.markdownTemplateUses,
      ]) {
        (this.refs.markdownTemplateUses as TemplateUseSite[]).push({ ...site, pointer });
      }
      const resolved = JSON.stringify(document.document, null, 2);
      return resolved === JSON.stringify(parseJsonc(cell.source), null, 2) ? null : resolved;
    });
  }

  /** Resolves a relative route or frame document id and records an issue if it leaves `@frames/`. */
  private resolveRelativeId(id: string, pointer: string): string {
    if (!isRelativeId(id)) {
      return id;
    }
    const resolved = resolveIdInDirectory(id, this.path);
    if (resolved === null) {
      this.#materializationIssues.push({
        kind: 'frame_reference',
        message: `"${id}" leaves @frames/.`,
        pointer,
      });
      return id;
    }
    return resolved;
  }

  /** Maps `alias` to source locations and fragments recorded at and below `pointer`. */
  private aliasPointer(pointer: string, alias: string): void {
    this.aliasLocations(pointer, alias);
    copyAliasedPointers(this.pointerToFragment, pointer, alias);
    copyAliasedPointers(this.#fragmentRoles, pointer, alias);
  }

  /** Records the active context's role for the fragment `key` at `pointer` if it differs from the kind `key` names. */
  private recordFragmentRole(key: string, pointer: string): void {
    const role = this.#activeContext.fragmentRole?.(key);
    if (role !== undefined && role !== nodeRole(key)) {
      this.#fragmentRoles.set(pointer, role);
    }
  }

  private registerFragment(obj: Record<string, unknown>, pointer: string): void {
    this.fragmentToPointer.set(obj, pointer);
    this.pointerToFragment.set(pointer, obj);
    // Runtime wrappers may change identity while retaining their props object.
    const props = Object.values(obj)[0];
    if (props !== null && typeof props === 'object') {
      this.fragmentToPointer.set(props, pointer);
    }
  }

  /**
   * Register `withBlock` / `withExpression` shorthand children — a
   * `@block/...`, `@element/...`, or `@expr/...` **property** inside a larger
   * object (e.g. `{ "extend": …, "@block/panel": {…} }`) — as addressable
   * fragments in their own right. The authored JSON has no single-key wrapper
   * object at that position (the reducer reconstructs one at runtime), so the
   * pointer→fragment direction stores a synthesized wrapper, and the
   * object→pointer direction keys by the property value, whose identity the
   * reducers preserve. This is what lets errors, inspect's "open in editor",
   * and copy resolve to the shorthand child instead of the nearest enclosing
   * wrapper. Runs children-first (materialize order), so a real single-key
   * fragment nested at a `@`-typed key keeps its own registration.
   */
  private registerShorthandChildren(obj: Record<string, unknown>, pointer: string): void {
    for (const [key, value] of Object.entries(obj)) {
      if (fragmentKind(key) === null) {
        continue;
      }
      // Primitive shorthand (`"@block/text": "body"`) has no object to key
      // by; identity-based pointer lookups can never target it anyway.
      if (value === null || typeof value !== 'object') {
        continue;
      }
      if (this.fragmentToPointer.has(value)) {
        continue;
      }
      const childPointer = `${pointer}/${escapePointerSegment(key)}`;
      this.fragmentToPointer.set(value, childPointer);
      const fragment = { [key]: value };
      this.pointerToFragment.set(childPointer, fragment);
      this.recordFragmentRole(key, childPointer);
      this.defineQuery(key, fragment);
    }
  }

  /**
   * Enters the context of the value at `pointer` before materializing it. The
   * root takes {@link rootContext}; every other value asks the context of its
   * container.
   */
  protected override materialize(node: JsoncNode, pointer: string): unknown {
    const parentContext = this.#activeContext;
    let context = this.rootContext;
    if (pointer !== '') {
      context = parentContext.child(childKey(node, pointer), new JsoncNodeView(node));
    }
    this.#activeContext = context;
    try {
      const value = super.materialize(node, pointer);
      indexDocumentValue(value, {
        data: context === dataContext,
        dataFragments: context !== dataContext && isDataPosition(context),
      });
      // The root is materialized last, after every value below it. A document
      // parses before schema validation, so the root may be of any JSON type.
      if (pointer === '') {
        this.definitionNode.defineEntries(value, null);
      }
      return value;
    } finally {
      this.#activeContext = parentContext;
    }
  }
}

/** The property name or array index under which `node` sits, read from the parse tree. */
function childKey(node: JsoncNode, pointer: string): string | number {
  const parent = node.parent;
  if (parent?.type === 'property') {
    return String(parent.children?.[0]?.value);
  }
  return Number(pointer.slice(pointer.lastIndexOf('/') + 1));
}

/** Reads a parse node's type and property names on demand. */
class JsoncNodeView implements AuthoredNodeView {
  readonly #node: JsoncNode;
  #keys: readonly string[] | undefined;

  constructor(node: JsoncNode) {
    this.#node = node;
  }

  get type(): AuthoredNodeView['type'] {
    return this.#node.type as AuthoredNodeView['type'];
  }

  get keys(): readonly string[] {
    if (this.#keys === undefined) {
      this.#keys =
        this.#node.type === 'object'
          ? (this.#node.children ?? []).map((property) => String(property.children?.[0]?.value))
          : [];
    }
    return this.#keys;
  }

  get length(): number {
    return this.#node.type === 'array' ? (this.#node.children?.length ?? 0) : 0;
  }
}

/**
 * If `properties` is a single-property object whose key denotes an
 * authored fragment (`@block/...`, `@element/...`, or `@expr/...`),
 * return that key; otherwise return `null`.
 */
function getFragmentKey(properties: JsoncNode[]): string | null {
  if (properties.length !== 1) {
    return null;
  }
  const keyNode = properties[0]!.children?.[0];
  if (!keyNode || typeof keyNode.value !== 'string') {
    return null;
  }
  const key = keyNode.value;
  return fragmentKind(key) === null ? null : key;
}

/**
 * Parses one Markdown cell's `@block/*` source using the path of the file that
 * contains it. Relative template refs, file paths, and frame ids resolve
 * against that file's directory, including those in the cells of Markdown
 * nested in the cell.
 *
 * A local ref (`#/block/name`) in Markdown text of a document is qualified
 * with that document's templates file. A notebook defines no templates, so a
 * local ref in a notebook stays as authored and resolves in the frame the
 * notebook renders in.
 */
export class NotebookCellDocument extends SourceDocument<unknown> {
  protected override readonly rootContext = valueContext;
  #localTemplatesFileId: string | null = null;

  protected override get localTemplatesFileId(): string | null {
    return this.#localTemplatesFileId;
  }

  /**
   * A cell document is parsed to resolve, validate, or render one cell. It is
   * not a document of a frame runtime, so no evaluation reads its nodes.
   */
  protected override defineQuery(): void {}

  /**
   * Parses a `block` cell. `localTemplatesFileId` qualifies the cell's local
   * template refs, as for the document that contains the Markdown text. When
   * it is omitted, local refs stay unchanged and name a template of the
   * document the cell renders in.
   */
  static fromText(
    text: string,
    options: { path: string; localTemplatesFileId?: string | null },
  ): NotebookCellDocument {
    return super.parseSource<unknown, NotebookCellDocument>(text, null, (doc) => {
      doc.path = options.path;
      doc.#localTemplatesFileId = options.localTemplatesFileId ?? null;
    });
  }
}
