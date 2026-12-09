/**
 * The distinct fragment types present in a document, partitioned by
 * fragment kind. Collected during the materialize walk so consumers can
 * preload the lazily-loaded modules a document needs (block reducers,
 * expression compilers, element components) before rendering it.
 */
export interface UsedFragmentTypes {
  /** `@block/*` types authored in the document. */
  blocks: ReadonlySet<string>;
  /** `@element/*` types authored in the document. */
  elements: ReadonlySet<string>;
  /** `@expr/*` types authored in the document. */
  expressions: ReadonlySet<string>;
}

/**
 * The {@link UsedFragmentTypes} bucket a single-key fragment belongs to —
 * derived from its `@block/`/`@element/`/`@expr/` prefix — or `null` when the
 * key is not an authored fragment. The single source of truth for the
 * fragment-kind taxonomy.
 */
export function fragmentKind(key: string): keyof UsedFragmentTypes | null {
  if (key.startsWith('@block/')) {
    return 'blocks';
  }
  if (key.startsWith('@element/')) {
    return 'elements';
  }
  if (key.startsWith('@expr/')) {
    return 'expressions';
  }
  return null;
}

/** A fresh, empty, mutable {@link UsedFragmentTypes}. */
export function emptyUsedTypes(): Record<keyof UsedFragmentTypes, Set<string>> {
  return { blocks: new Set(), elements: new Set(), expressions: new Set() };
}
