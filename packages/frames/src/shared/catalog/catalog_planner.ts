import { abortError, onAbort, withAbort } from '@noemata/std/abort.ts';
import { coalesceByKey } from '@noemata/std/coalesce_by_key.ts';
import type { CatalogError } from './catalog_kind.ts';
import { catalogFilterKey, type CatalogFilter } from './catalog_filter.ts';
import type { ObjectKind } from './object_keys.ts';

/** What a publication of the draft does to an object's definition key. */
export type CatalogChangeKind = 'added' | 'modified';

/** Refs of objects that a publication adds or modifies. A deleted object has no catalog row and is not listed. */
export type CatalogChanges = ReadonlyMap<string, CatalogChangeKind>;

/** The outcome of comparing the draft's objects of one kind with the served revision. */
export interface CatalogPlan {
  changes: CatalogChanges;
  /** The files whose objects could not be compared. Their objects are not in `changes`. */
  errors: readonly CatalogError[];
}

export const NO_CATALOG_PLAN: CatalogPlan = { changes: new Map(), errors: [] };

/**
 * Compares the draft's objects of `kind` with the served revision, as a
 * publication preview does. `filter` selects the files whose objects are
 * compared.
 */
export interface CatalogPlanner {
  plan(kind: ObjectKind, filter: CatalogFilter, signal: AbortSignal): Promise<CatalogPlan>;
}

/**
 * Keeps each plan of `planner` by kind and filter while `version()` returns
 * the value it returned when the plan started. A kept plan runs under
 * `signal`, the owner's lifetime, so a caller that aborts stops waiting
 * without cancelling the plan for other callers. A plan that rejects is
 * dropped, so the next call plans again.
 */
export function cachedCatalogPlanner(
  planner: CatalogPlanner,
  version: () => string,
  signal: AbortSignal,
): CatalogPlanner {
  type Request = { kind: ObjectKind; filter: CatalogFilter };
  const memoize = () =>
    coalesceByKey(
      ({ kind, filter }: Request) => planner.plan(kind, filter, signal),
      ({ kind, filter }) => `${kind}\0${catalogFilterKey(filter)}`,
    );
  let plannedAt = version();
  let plans = memoize();
  return {
    plan(kind, filter, callerSignal) {
      const current = version();
      if (current !== plannedAt) {
        plannedAt = current;
        plans = memoize();
      }
      return withAbort(plans({ kind, filter }), callerSignal);
    },
  };
}

/** An object change, as the preview response reports it. */
export interface PlannedObjectChange {
  ref: string;
  kind: 'added' | 'modified' | 'deleted';
}

/** A file of a revision whose objects a preview could not resolve. */
export interface UnresolvedPreviewFile {
  revision: 'served' | 'proposed';
  /** The kind of the objects the file declares. */
  kind: ObjectKind;
  path: string;
  message: string;
}

/**
 * The options of a preview without validation that compares the objects of
 * `kinds` in the files `filter` selects. The preview reads only the files that
 * declare objects of `kinds`.
 */
export function previewRequestOf(
  filter: CatalogFilter,
  kinds: readonly ObjectKind[],
): {
  validate: false;
  kinds: ObjectKind[];
  paths?: string[];
  owner?: string;
  subtree?: boolean;
  imports?: boolean;
} {
  return {
    validate: false,
    kinds: [...kinds],
    ...(filter.paths === null ? {} : { paths: [...filter.paths] }),
    ...(filter.owner === null ? {} : ownerRequest(filter.owner)),
  };
}

/** The preview options that select the files of `owner`. */
function ownerRequest(owner: NonNullable<CatalogFilter['owner']>): {
  owner: string;
  subtree?: boolean;
  imports?: boolean;
} {
  switch (owner.scope) {
    case 'self':
      return { owner: owner.frameId, subtree: false };
    case 'subtree':
      return { owner: owner.frameId, subtree: true };
    case 'imports':
      return { owner: owner.frameId, imports: true };
  }
}

/** The parts of a publication preview that {@link catalogPlanOf} reads. */
export interface CatalogPreviewResult {
  objects: Record<ObjectKind, readonly PlannedObjectChange[]>;
  unresolved: readonly UnresolvedPreviewFile[];
}

/** Previews the draft's objects of `kinds` in the files `filter` selects, without validation. */
export type CatalogPreview = (
  kinds: readonly ObjectKind[],
  filter: CatalogFilter,
  signal: AbortSignal,
) => Promise<CatalogPreviewResult>;

interface PreviewBatch {
  readonly kinds: Set<ObjectKind>;
  /** The callers whose signals have not aborted. The preview aborts when none remain. */
  waiting: number;
  readonly controller: AbortController;
  readonly result: PromiseWithResolvers<CatalogPreviewResult>;
}

/**
 * Batches `plan` calls with the same filter that arrive in one macrotask into
 * one preview. The preview covers the union of their kinds and aborts when all
 * callers' signals have aborted.
 */
export function batchedCatalogPlanner(preview: CatalogPreview): CatalogPlanner {
  const pending = new Map<string, PreviewBatch>();
  const send = (key: string, batch: PreviewBatch, filter: CatalogFilter) => {
    if (pending.get(key) === batch) {
      pending.delete(key);
    }
    if (batch.controller.signal.aborted) {
      batch.result.reject(abortError());
      return;
    }
    preview([...batch.kinds], filter, batch.controller.signal).then(
      batch.result.resolve,
      batch.result.reject,
    );
  };
  return {
    plan(kind, filter, signal) {
      if (signal.aborted) {
        return Promise.reject(abortError());
      }
      const key = catalogFilterKey(filter);
      let batch = pending.get(key);
      // A batch whose callers all aborted before it was sent sends nothing.
      if (batch === undefined || batch.controller.signal.aborted) {
        const created: PreviewBatch = {
          kinds: new Set(),
          waiting: 0,
          controller: new AbortController(),
          result: Promise.withResolvers(),
        };
        // When every caller has aborted, nothing observes the batch's rejection.
        created.result.promise.catch(() => {});
        pending.set(key, created);
        setTimeout(() => send(key, created, filter), 0);
        batch = created;
      }
      const joined = batch;
      joined.kinds.add(kind);
      joined.waiting += 1;
      const stopListening = onAbort(signal, () => {
        joined.waiting -= 1;
        if (joined.waiting === 0) {
          joined.controller.abort();
        }
      });
      return withAbort(joined.result.promise, signal)
        .then((result) => catalogPlanOf(result, kind))
        .finally(stopListening);
    },
  };
}

/**
 * The refs of `kind` that a preview adds or modifies, and the files of `kind`
 * whose objects it could not compare. Deleted objects have no catalog row and are
 * left out.
 */
export function catalogPlanOf(preview: CatalogPreviewResult, kind: ObjectKind): CatalogPlan {
  const changes = new Map<string, CatalogChangeKind>();
  for (const change of preview.objects[kind]) {
    if (change.kind !== 'deleted') {
      changes.set(change.ref, change.kind);
    }
  }
  return {
    changes,
    errors: preview.unresolved
      .filter((file) => file.kind === kind)
      .map((file) => ({
        path: file.path,
        error: new Error(
          `The publication preview could not compare the ${file.revision} revision of this file: ${file.message}`,
        ),
      })),
  };
}
