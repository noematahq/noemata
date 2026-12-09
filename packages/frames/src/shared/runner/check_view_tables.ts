import { describeError } from '@noemata/std/error.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { ViewChecks } from '../db/db_view_metadata.ts';
import type { FrameRouteParams } from '../db/frame_route_params.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { ViewLookupHost } from '../store/view_lookup_host.ts';

/** A view table whose columns the backend could not resolve. */
export interface ViewTableIssue {
  /** The view's alias for the table. */
  table: string;
  message: string;
}

export interface CheckViewTablesOptions {
  frameStore: FrameStore;
  dbEngine: DBEngine;
  routeId: string;
  params: FrameRouteParams;
  signal: AbortSignal;
  /** The run's shared {@link ViewChecks}; absent, every table is checked afresh. */
  checked?: ViewChecks;
}

/**
 * Resolve every table in the route's view against the live backend, reporting
 * the ones whose columns can't be resolved.
 *
 * This is deliberately **not** left to the render, and deliberately the
 * expensive shape: `DBViewMetadata.check` asks the backend to resolve every scalar
 * expression, one `DESCRIBE` per table, where a render only ever asks which
 * names a table carries (`columnNames`, one probe per *physical* table) and so
 * cannot notice a scalar that doesn't compile. Checking up front is what makes
 * a broken view deterministic instead of a race against settle time.
 *
 * A failure here means the view's projection doesn't resolve — a scalar
 * referencing a column the table doesn't have, or a table that doesn't exist.
 * The frame will still render (queries that don't touch the broken part
 * succeed), which is exactly why nothing else reports it.
 */
export async function checkViewTables(options: CheckViewTablesOptions): Promise<ViewTableIssue[]> {
  const { frameStore, dbEngine, routeId, params, signal, checked } = options;

  // A route may name a section, which renders against the view its page
  // compiled — so the view checked is the page's, the same one the render uses.
  const { host } = await frameStore.resolveRouteDescent(routeId);
  // The check reads the view once outside a render, on a node host of its own.
  using lookups = new ViewLookupHost(frameStore);
  const view = await lookups.discover(dbEngine, () =>
    frameStore.getRouteInvocation(host.frameId, params),
  );
  const metadata = dbEngine.metadata(view);

  const check = async (table: string): Promise<ViewTableIssue | null> => {
    try {
      await metadata.check(table, { signal, checks: checked });
      return null;
    } catch (error) {
      return { table, message: describeError(error) };
    }
  };

  const results = await Promise.all([...view.parameterized.relations.keys()].map(check));
  return results.filter((issue): issue is ViewTableIssue => issue !== null);
}
