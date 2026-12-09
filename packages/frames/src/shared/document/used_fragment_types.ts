import { analyzeFragments, type FragmentAnalysis } from './fragment_analysis.ts';
import { emptyUsedTypes, fragmentKind, type UsedFragmentTypes } from './fragment_types.ts';

const typesByAnalysis = new WeakMap<FragmentAnalysis, UsedFragmentTypes>();

/** Collect node types from the indexed occurrences in an authored subtree. */
export function collectUsedTypes(value: unknown): UsedFragmentTypes {
  const analysis = analyzeFragments(value);
  const existing = typesByAnalysis.get(analysis);
  if (existing !== undefined) {
    return existing;
  }
  const used = emptyUsedTypes();
  for (const { key } of analysis.occurrences()) {
    const kind = fragmentKind(key);
    if (kind !== null) {
      used[kind].add(key);
    }
  }
  typesByAnalysis.set(analysis, used);
  return used;
}

/**
 * Union several {@link UsedFragmentTypes} into one — e.g. to aggregate
 * a frame's own types with those of the template files it pulls in.
 */
export function mergeUsedTypes(parts: Iterable<UsedFragmentTypes>): UsedFragmentTypes {
  const used = emptyUsedTypes();
  for (const part of parts) {
    for (const kind of ['blocks', 'elements', 'expressions'] as const) {
      for (const type of part[kind]) {
        used[kind].add(type);
      }
    }
  }
  return used;
}

/**
 * Returns the document's fragment types and those in the template subtrees
 * supplied by its template sources.
 */
export function renderUsedTypes(
  document: { definition: unknown },
  sources: readonly { templates: unknown }[],
): UsedFragmentTypes {
  return mergeUsedTypes([
    collectUsedTypes(document.definition),
    ...sources.map((source) => collectUsedTypes(source.templates)),
  ]);
}
