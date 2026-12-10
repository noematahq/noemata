import type { ReactNode } from 'react';
import { BehaviorSubject, map } from 'rxjs';
import { LuLayoutDashboard } from 'react-icons/lu';
import type { FrameCatalog } from '@noemata/frames/shared/store/frame_catalog.ts';
import { frameEntryFrameId } from '@noemata/frames/shared/store/frame_entry_frame_id.ts';
import {
  DEFAULT_CATALOG_TIME_BOUND,
  type CatalogTimeBound,
  type FrameEntry,
} from '@noemata/frames/shared/store/frame_store_types.ts';
import type { FrameTitleRenderer } from '@noemata/frames/shared/document/render_frame_title.ts';
import type { IconSource } from '@noemata/frames-store/icon_source.ts';
import { buildRouteHref } from '../../pages/frame_detail/frame_url.ts';
import type { Command, CommandLink, CommandSearchProvider } from '../command/command_types.ts';

/** Namespace prefix for every command produced by the frame search provider. */
const FRAME_COMMAND_ID_PREFIX = 'frame:';

/**
 * Shared `group` for direct (non-parameterized) results, collapsing them into
 * one block capped like a parameterized frame's instances. Cannot collide with
 * a route — those always carry a `{Name}` segment.
 */
const DIRECT_FRAMES_GROUP = 'frames';

/**
 * Debounce for the query-dependent expansion lookups. A keystroke aborts any
 * in-flight lookup immediately (via `search$`'s `switchMap`) and the next fires
 * only after the query settles for this long.
 */
const FRAME_SEARCH_DEBOUNCE_MS = 250;

/** Predicate scoping the command palette to frame results only. */
export function isFrameCommand(command: Command): boolean {
  return command.id.startsWith(FRAME_COMMAND_ID_PREFIX);
}

/**
 * Builds a stream command-search provider over `catalog`: the query stream is
 * handed to {@link FrameCatalog.search$}, and every matching frame maps to a
 * navigable command link — href and label resolved from the entry's id and (for
 * an expanded parameterized instance) its `params`. The command id is namespaced
 * under `frame:` and keyed off the href, so sibling instances of one
 * parameterized frame don't collide on the shared route.
 *
 * `search$` emits cumulative, append-only lists (direct matches first, each
 * parameterized lookup appended as it resolves), so the palette can render
 * results as they arrive without rows shifting; its `pending` flag passes
 * through, keeping the palette's searching indicator on until the last lookup
 * settles. Instances of one parameterized frame arrive adjacent and share the
 * route as their command `group`; direct frames share
 * {@link DIRECT_FRAMES_GROUP} — so each renders as one collapsible block.
 *
 * The time window that bounds parameterized-instance expansion is owned here, as
 * session-scoped state: a {@link BehaviorSubject} created per returned stream
 * (i.e. per palette open) and torn down with it, so it lives and dies with the
 * search session rather than on a broad, long-lived context. It defaults to the
 * last 15 minutes.
 *
 * Subscribing the returned stream (the palette, for its open session) holds the
 * catalog's frame listing warm; unsubscribing on close releases it. Only
 * `search$` is needed, so the parameter is narrowed to it — which also keeps
 * this unit testable with a lightweight fake.
 *
 * TODO(search-further): surface a "Search further (all time)" affordance that
 * widens the window when a non-empty query returns no in-window results. The
 * plan is to inject it as a command (on a 0-result emission) whose `execute`
 * pushes `'unbounded'` into `timeBound$` — `search$` then re-runs the query
 * against all of history. That needs two things this seam is shaped for but does
 * not yet build:
 *   1. A `keepOpen` affordance on `CommandAction` (the command framework's
 *      `handleExecute` currently always `close()`s the palette before running a
 *      command, which would dismiss it instead of re-searching in place).
 *   2. Resetting the window to {@link DEFAULT_CATALOG_TIME_BOUND} when the query
 *      changes (derive `timeBound$` from `query$`) and when the session ends
 *      (teardown of this closure — verify the palette actually unmounts on close
 *      so the subject is recreated fresh next open).
 */
export function createFrameSearchProvider(
  catalog: Pick<FrameCatalog, 'search$'>,
  titles: FrameTitleRenderer,
  /** Renders a page icon for a command palette entry. */
  renderIcon: (icon: IconSource) => ReactNode,
): CommandSearchProvider {
  return (query$) => {
    const timeBound$ = new BehaviorSubject<CatalogTimeBound>(DEFAULT_CATALOG_TIME_BOUND);
    return catalog.search$(query$, timeBound$, { debounceMs: FRAME_SEARCH_DEBOUNCE_MS }).pipe(
      map(({ entries, pending }) => ({
        commands: entries.map((entry) => toCommandLink(entry, titles, renderIcon)),
        pending,
      })),
    );
  };
}

/** Maps a matched frame entry to its navigable command link. */
function toCommandLink(
  entry: FrameEntry,
  titles: FrameTitleRenderer,
  renderIcon: (icon: IconSource) => ReactNode,
): CommandLink {
  const href = buildRouteHref(entry.id, entry.params);
  const params = entry.params ?? {};
  // The fully-qualified concrete frame id (params substituted), shown beneath
  // the title so every result names its exact navigation target.
  const instanceId = frameEntryFrameId(entry);
  return {
    id: `${FRAME_COMMAND_ID_PREFIX}${href}`,
    label: titles.render(entry.title, params),
    description: instanceId,
    icon: entry.icon ? renderIcon(entry.icon) : <LuLayoutDashboard />,
    href,
    carriesAmbientSearch: true,
    // Instances of one parameterized frame share its route; direct frames
    // share one block of their own — either way the palette collapses the run.
    group: entry.params ? entry.id : DIRECT_FRAMES_GROUP,
  };
}
