import type { FrameCatalog } from '../../../store/frame_catalog.ts';
import type { FrameEntry } from '../../../store/frame_store_types.ts';

/**
 * Search the catalog with a fresh, non-aborting signal (`find` requires one) —
 * per call, so no test can abort another's. The bound is unbounded so assertions
 * exercise the catalog's own mechanics against the fixed-timestamp canonical
 * dataset, independent of its default time window (which would otherwise filter
 * the fixture's past rows out).
 */
export function search(catalog: FrameCatalog, query: string): Promise<FrameEntry[]> {
  return catalog.find(query, { signal: new AbortController().signal, timeBound: 'unbounded' });
}
