import { resolveAuthoredPath } from '@noemata/frames-store/resolve_workspace_path.ts';
import { analyzeFragments } from '../document/fragment_analysis.ts';

/**
 * Template files referenced by a document, collected in a single walk. File
 * ids are workspace paths (`@frames/...`).
 */
export interface DocumentRefs {
  /** Fully-qualified workspace paths appearing in `@block/use` or `@expr/use`. */
  templateFiles: ReadonlySet<string>;
  /**
   * Fully-qualified workspace paths appearing in `@block/use_lazy` or
   * `@expr/use_lazy`. Validation checks that they exist; the template closure
   * of the document does not include them.
   */
  lazyTemplateFiles: ReadonlySet<string>;
  /**
   * Template uses in the `block` cells of literal Markdown text, with refs
   * resolved against the document. Each pointer names the Markdown text.
   */
  markdownTemplateUses: readonly TemplateUseSite[];
  /**
   * The template uses that the document declares outside its fragments: the
   * `use` of an entry, of a workflow's guide, and of the body of a resource or
   * connector template. A context records one when it resolves the `use`
   * (`MaterializationServices.resolveDeclaredUse`). A merge keeps the sites
   * whose value the merged value still holds and reads their refs from it.
   */
  declarationUses: readonly DeclarationUseSite[];
}

/** A template use that a document declares outside its fragments. */
export interface DeclarationUseSite {
  /**
   * The kind of template the use names: `block` for a block template, as the
   * guide of a workflow declares, and `entry` for a template of the kind of
   * the declaring entry, which is a resource, connector or workflow template.
   */
  kind: 'block' | 'entry';
  /** The JSON pointer of the `use` value. */
  pointer: string;
  /** Whether the use loads its file when it renders, as `@block/use_lazy` does. */
  lazy: boolean;
}

/** A template use, and the JSON pointer of the node that holds it. */
export interface TemplateUseSite {
  ref: string;
  kind: 'block' | 'expression';
  /** Whether the use loads the ref's file when it renders, as `@block/use_lazy` does. */
  lazy: boolean;
  pointer: string;
}

/** The expression key of a connector call. */
export const CONNECT_KEY = '@expr/connect';

/** A property key that instantiates a template. */
export interface TemplateUseKey {
  key: string;
  kind: 'block' | 'expression';
  /** Whether the node loads the ref's file when it renders, outside the document's template closure. */
  lazy: boolean;
}

/** Every property key that instantiates a block or expression template. */
export const TEMPLATE_USE_KEYS: readonly TemplateUseKey[] = [
  { key: '@block/use', kind: 'block', lazy: false },
  { key: '@expr/use', kind: 'expression', lazy: false },
  { key: '@block/use_lazy', kind: 'block', lazy: true },
  { key: '@expr/use_lazy', kind: 'expression', lazy: true },
];

const TEMPLATE_USE_KEY_BY_NAME = new Map(TEMPLATE_USE_KEYS.map((use) => [use.key, use]));

/** The template use that property `key` denotes, or `null`. */
export function templateUseForKey(key: string): TemplateUseKey | null {
  return TEMPLATE_USE_KEY_BY_NAME.get(key) ?? null;
}

/** The file part of a `<file>#<name>` template ref, or `null` for a ref without one. */
export function templateRefFile(ref: string): string | null {
  const hashIdx = ref.indexOf('#');
  return hashIdx > 0 ? ref.slice(0, hashIdx) : null;
}

/**
 * The ref string carried by a use input — a bare string, or the `ref` of
 * `{ ref, params }` (mirroring `TemplateUseInput`) — or `undefined` for any
 * other shape.
 */
export function readUseRef(input: unknown): string | undefined {
  if (Array.isArray(input)) {
    return readUseRef(input[1]);
  }
  if (typeof input === 'string') {
    return input;
  }
  if (input !== null && typeof input === 'object') {
    const ref = (input as { ref?: unknown }).ref;
    if (typeof ref === 'string') {
      return ref;
    }
  }
  return undefined;
}

/**
 * Rewrite a single `@block/use` / `@expr/use` value in-place:
 *   - The file part resolves with {@link resolveAuthoredPath} against the
 *     authoring file (`selfFileId`, always the file's workspace path).
 *   - Local refs (`#/...`, `#name`) are qualified with
 *     `localTemplatesFileId`. `null` leaves the ref unchanged when the file
 *     defines no templates of its own.
 *
 * A rewritten *other*-file id is added to `templateFiles`; the authoring
 * file itself is not — its templates register directly on the registry, so
 * it is never a template-file dependency of itself.
 *
 * Bare names without a `#` contribute nothing.
 * The accepted input shapes mirror `BlockUseInput` / `ExprUseInput`: a
 * bare string ref, or `{ ref, params }` where `ref` is the string.
 */
export function rewriteUseInput(
  value: unknown,
  templateFiles: Set<string>,
  selfFileId: string,
  localTemplatesFileId: string | null,
): unknown {
  if (Array.isArray(value)) {
    value[1] = rewriteUseInput(value[1], templateFiles, selfFileId, localTemplatesFileId);
    return value;
  }
  if (typeof value === 'string') {
    return rewriteRef(value, templateFiles, selfFileId, localTemplatesFileId);
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (typeof obj.ref === 'string') {
      obj.ref = rewriteRef(obj.ref, templateFiles, selfFileId, localTemplatesFileId);
    }
  }
  return value;
}

function rewriteRef(
  ref: string,
  templateFiles: Set<string>,
  selfFileId: string,
  localTemplatesFileId: string | null,
): string {
  const hashIdx = ref.indexOf('#');
  if (hashIdx === -1) {
    return ref;
  }
  if (hashIdx === 0) {
    return localTemplatesFileId === null ? ref : localTemplatesFileId + ref;
  }
  const filePart = ref.slice(0, hashIdx);
  const tail = ref.slice(hashIdx);
  const fileId = resolveAuthoredPath(filePart, selfFileId);
  if (fileId !== selfFileId) {
    templateFiles.add(fileId);
  }
  return fileId + tail;
}

/** Returns the template uses in `value` outside literal data, lazy or not. */
export function templateUseSites(value: unknown): TemplateUseSite[] {
  const sites: TemplateUseSite[] = [];
  for (const { key, input, pointer, dataDepth } of analyzeFragments(value).occurrences()) {
    const use = dataDepth > 0 ? null : templateUseForKey(key);
    const ref = use === null ? undefined : readUseRef(input);
    if (use !== null && ref !== undefined) {
      sites.push({ ref, kind: use.kind, lazy: use.lazy, pointer });
    }
  }
  return sites;
}

/** Visit each `@expr/connect` call outside literal data, with its ref as authored. */
export function visitConnectorCalls(
  value: unknown,
  visit: (ref: string, site: object) => void,
): void {
  for (const { key, input, site, dataDepth } of analyzeFragments(value).occurrences()) {
    if (dataDepth > 0 || key !== CONNECT_KEY) {
      continue;
    }
    const ref = readUseRef(input);
    if (ref !== undefined) {
      visit(ref, site);
    }
  }
}

/**
 * Visits each template use outside literal data, including lazy uses, without
 * interpreting invocation positions.
 */
export function visitTemplateUses(
  value: unknown,
  visit: (ref: string, kind: 'block' | 'expression', site: object, lazy: boolean) => void,
): void {
  for (const { key, input, site, dataDepth } of analyzeFragments(value).occurrences()) {
    if (dataDepth > 0) {
      continue;
    }
    const use = templateUseForKey(key);
    const ref = use === null ? undefined : readUseRef(input);
    if (ref !== undefined && use !== null) {
      visit(ref, use.kind, site, use.lazy);
    }
  }
}
