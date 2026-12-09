import { escapePointerSegment } from '@noemata/cwd/json';
import { fragmentKind } from './fragment_types.ts';

/** A fragment property and its location relative to the analyzed subtree. */
export interface FragmentOccurrence {
  pointer: string;
  key: string;
  input: unknown;
  site: object;
  fragment: object;
  /** Number of data boundaries crossed from the requested subtree. Zero outside data. */
  dataDepth: number;
}

/** What an authored context says about a value being indexed. */
export interface IndexedPosition {
  /** The value and everything beneath it are authored data. */
  data: boolean;
  /** The value's own fragment keys have the `data` role, while its other properties may not. */
  dataFragments: boolean;
}

const UNDESCRIBED: IndexedPosition = { data: false, dataFragments: false };

type AnalysisEntry =
  | { occurrence: Omit<FragmentOccurrence, 'dataDepth'>; data: boolean }
  | { prefix: string; data: boolean; child: FragmentAnalysis };
const documents = new WeakMap<object, FragmentAnalysis>();

/** A compact subtree index; child indexes are shared by parsed and merged documents. */
export class FragmentAnalysis {
  readonly #entries: readonly AnalysisEntry[];
  /** Whether a context marked the analyzed value as authored data. */
  readonly data: boolean;

  constructor(entries: readonly AnalysisEntry[], data: boolean) {
    this.#entries = entries;
    this.data = data;
  }

  /** Iterate recorded fragments without inspecting authored values again. */
  *occurrences(prefix = '', dataDepth = 0): IterableIterator<FragmentOccurrence> {
    for (const entry of this.#entries) {
      const depth = dataDepth + (entry.data ? 1 : 0);
      if ('occurrence' in entry) {
        yield { ...entry.occurrence, pointer: prefix + entry.occurrence.pointer, dataDepth: depth };
      } else {
        yield* entry.child.occurrences(prefix + entry.prefix, depth);
      }
    }
  }

  get empty(): boolean {
    return this.#entries.length === 0;
  }
}

const empty = new FragmentAnalysis([], false);

/** Index an immutable document value after path normalization; cached children are reused. */
export function indexDocumentValue(
  value: unknown,
  position: IndexedPosition = UNDESCRIBED,
): FragmentAnalysis {
  return analyze(value, documents, position);
}

/** Read a document index, analyzing only new containers in generated or mutable input. */
export function analyzeFragments(value: unknown): FragmentAnalysis {
  return analyze(value, new WeakMap(), UNDESCRIBED);
}

function analyze(
  value: unknown,
  cache: WeakMap<object, FragmentAnalysis>,
  position: IndexedPosition,
): FragmentAnalysis {
  if (value === null || typeof value !== 'object') {
    return empty;
  }
  const existing = documents.get(value) ?? cache.get(value);
  if (existing !== undefined) {
    return existing;
  }
  const entries: AnalysisEntry[] = [];
  const analysis = new FragmentAnalysis(entries, position.data);
  // Authored JSON is acyclic; skip runtime objects that refer back to an ancestor.
  cache.set(value, empty);
  const properties = Object.entries(value);
  for (const [key, input] of properties) {
    const prefix = `/${escapePointerSegment(key)}`;
    if (!Array.isArray(value) && fragmentKind(key) !== null) {
      entries.push({
        data: position.dataFragments,
        occurrence: {
          pointer: properties.length === 1 ? '' : prefix,
          key,
          input,
          site: value,
          fragment: properties.length === 1 ? value : { [key]: input },
        },
      });
    }
    const child = analyze(input, cache, UNDESCRIBED);
    if (!child.empty) {
      // A generated value has no context, so a literal payload is also recognized by its key.
      // A container that an overlay merged has no context either, and its children keep theirs.
      const boundary = key === '@expr/literal' || (child.data && !position.data);
      entries.push({ prefix, data: boundary, child });
    }
  }
  const result = entries.length === 0 ? empty : analysis;
  cache.set(value, result);
  return result;
}
