import type { DocumentIssue } from '../store/frame_store_errors.ts';
import type { DeclarationUseSite } from '../templates/walk_use_refs.ts';
import { fragmentKind } from './fragment_types.ts';

/**
 * The role a fragment has at its authored position.
 *
 * - `block`, `expression`, `element`: a node of that kind.
 * - `operator`: an expression in operator position, where the pipeline supplies
 *   the source, such as a step of `@expr/pipeline`.
 * - `data`: authored data that nothing interprets as a node, such as the
 *   payload of `@expr/literal` or a template's `parameters`.
 * - `unknown`: a position no context describes.
 */
export type AuthoredRole = 'block' | 'expression' | 'operator' | 'element' | 'data' | 'unknown';

/** The parsed shape of an authored value, available before the value is materialized. */
export interface AuthoredNodeView {
  readonly type: 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null';
  /** Property names of an object in source order. Empty for other types. */
  readonly keys: readonly string[];
  /** The number of items in an array. Zero for other types. */
  readonly length: number;
}

/** Services available to a context when the object at its position is materialized. */
export interface MaterializationServices {
  pointer: string;
  /**
   * Resolves the template use input of a fragment that normalization creates
   * against the document, and adds its file to the document's template files.
   */
  rewriteUse(value: unknown): unknown;
  /**
   * Resolves `declaration.use`, a template use outside any fragment, against
   * the document, and records it as a declaration use of the document
   * (`DocumentRefs.declarationUses`) of the template kind `kind`. Its file is
   * added to the document's template files, or with `lazy` to the files that
   * load when the use renders, as for `@block/use_lazy`.
   */
  resolveDeclaredUse(
    declaration: Record<string, unknown>,
    kind: DeclarationUseSite['kind'],
    lazy: boolean,
  ): void;
  /** Resolves a connector call's ref against the document. */
  rewriteConnect(value: unknown): unknown;
  /** Registers a fragment that normalization created at `pointer`, in expression position. */
  registerFragment(fragment: Record<string, unknown>, pointer: string): void;
  /**
   * Resolves a relative route or frame document id against the document
   * directory. If the id leaves `@frames/`, returns it unchanged and reports an
   * issue. Other ids are returned unchanged.
   */
  resolveRelativeId(id: string, pointer: string): string;
  /**
   * Resolves relative references in Markdown `block` cells against the
   * document and adds referenced template files to its refs. `pointer` names
   * the Markdown text.
   */
  resolveMarkdown(text: string, pointer: string): string;
  /** Adds an issue to the ones the document reports when it is validated. */
  reportIssue(issue: DocumentIssue): void;
  /**
   * Maps `alias` to source locations and fragments recorded at and below
   * `pointer` after normalization renames a property.
   */
  aliasPointer(pointer: string, alias: string): void;
}

/**
 * The context of one authored position. A document's root context decides the
 * contexts of its children, and each child decides its own children, before
 * the parser descends into them. {@link materialized} runs after the object at
 * the position is materialized, children first.
 */
export interface AuthoredContext {
  /** The context of the value at `key` of the object or array at this position. */
  child(key: string | number, node: AuthoredNodeView): AuthoredContext;
  /**
   * The role of a fragment keyed by `key` at this position. Absent where a
   * fragment is a node of the kind its key names.
   */
  fragmentRole?(key: string): AuthoredRole;
  materialized?(value: Record<string, unknown>, services: MaterializationServices): void;
}

/** Decides a context from the shape of the authored value at a position. */
type AuthoredContextFactory = (node: AuthoredNodeView) => AuthoredContext;

const inputContextFactories = new Map<string, AuthoredContextFactory>();

/** Registers the input context of one fragment type. The factory receives the shape of its input. */
export function registerFragmentInputContext(key: string, factory: AuthoredContextFactory): void {
  inputContextFactories.set(key, factory);
}

/** The role of a fragment keyed by `key` in a position that interprets nodes. */
export function nodeRole(key: string): AuthoredRole {
  switch (fragmentKind(key)) {
    case 'blocks':
      return 'block';
    case 'expressions':
      return 'expression';
    case 'elements':
      return 'element';
    default:
      throw new Error(`"${key}" names no fragment kind.`);
  }
}

/** The registered input context of the property `key`, or `otherwise`. */
function inputContextOr(
  key: string | number,
  node: AuthoredNodeView,
  otherwise: AuthoredContext,
): AuthoredContext {
  return (
    (typeof key === 'string' ? inputContextFactories.get(key)?.(node) : undefined) ?? otherwise
  );
}

/**
 * A position that holds a block, expression, or element. Each fragment's role
 * is the kind named by its key.
 */
export const valueContext: AuthoredContext = {
  child: (key, node) => inputContextOr(key, node, valueContext),
};

/**
 * A position with no declared context. Its children are also unknown, except
 * when a fragment type has a registered input context.
 */
export const unknownContext: AuthoredContext = {
  child: (key, node) => inputContextOr(key, node, unknownContext),
  fragmentRole() {
    return 'unknown';
  },
};

/** Authored data. Everything beneath it is data, whatever its keys. */
export const dataContext: AuthoredContext = {
  child() {
    return dataContext;
  },
  fragmentRole() {
    return 'data';
  },
};

/**
 * A position that expects an expression in operator position, such as a step
 * of `@expr/pipeline` or of a workflow's `steps`.
 */
export const operatorContext: AuthoredContext = {
  child: valueContext.child,
  fragmentRole(key) {
    return fragmentKind(key) === 'expressions' ? 'operator' : nodeRole(key);
  },
};

/**
 * Whether `context` is a data position. A data position gives every fragment
 * key the `data` role, so one key answers for all of them.
 */
export function isDataPosition(context: AuthoredContext): boolean {
  return context.fragmentRole?.('@expr/literal') === 'data';
}

/** The context of each item of a list of expression steps: a head expression, then operators. */
export const stepsContext: AuthoredContext = {
  child(key) {
    return key === 0 ? valueContext : operatorContext;
  },
};

/**
 * A declaration whose named children use the contexts in `children`. Other
 * properties use `fallback`, or {@link unknownContext} when no fallback is set.
 */
export function declarationContext(
  children: Readonly<Record<string, AuthoredContext | AuthoredContextFactory>>,
  options: {
    fallback?: AuthoredContext;
    materialized?: AuthoredContext['materialized'];
  } = {},
): AuthoredContext {
  const fallback = options.fallback ?? unknownContext;
  return {
    child(key, node) {
      if (typeof key === 'string' && Object.hasOwn(children, key)) {
        const child = children[key]!;
        return typeof child === 'function' ? child(node) : child;
      }
      return fallback.child(key, node);
    },
    fragmentRole: fallback.fragmentRole,
    materialized: options.materialized,
  };
}

/**
 * A map whose named values share one context, such as resource entries or
 * templates of one kind. Fragment roles come from `entry`; array items are
 * unknown because arrays have no user-named entries.
 */
export function mapContext(
  entry: AuthoredContext,
  materialized?: AuthoredContext['materialized'],
): AuthoredContext {
  return {
    child: (key) => (typeof key === 'number' ? unknownContext : entry),
    fragmentRole: (key) => entry.fragmentRole?.(key) ?? 'unknown',
    materialized,
  };
}

/** An entry whose `use` field is a template ref, as in resources and connectors files. */
export const entryWithUseContext: AuthoredContext = declarationContext(
  {},
  {
    materialized(value, services) {
      if ('use' in value) {
        services.resolveDeclaredUse(value, 'entry', false);
      }
    },
  },
);

/** Named entries of {@link entryWithUseContext}. */
export const entriesWithUseContext: AuthoredContext = mapContext(entryWithUseContext);
