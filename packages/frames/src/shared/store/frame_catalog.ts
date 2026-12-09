import type { Observable } from 'rxjs';
import {
  combineLatest,
  concat,
  firstValueFrom,
  from,
  fromEvent,
  last,
  map,
  merge,
  of,
  race,
  scan,
  switchMap,
  timer,
} from 'rxjs';
import { NodeHostEntry } from '@noemata/std/node_host_entry.ts';
import type { AbsoluteTimerange } from '@noemata/std/timerange/timerange_types.ts';
import {
  isRelativeTimerange,
  resolveRelativeTimerange,
} from '@noemata/std/timerange/timerange_utils.ts';
import type { FrameParam } from '@noemata/frames-schema/document/frame_definition.ts';
import { mapIconFiles, type IconSource } from '@noemata/frames-store/icon_source.ts';
import { resolveAuthoredPath } from '@noemata/frames-store/resolve_workspace_path.ts';
import { WorkspacePathError } from '@noemata/frames-store/resolve_workspace_path_errors.ts';
import { pathToFrameDocumentId, pathToPageId } from '@noemata/frames-store/get_frame_paths.ts';
import { abortableShareReplay } from '../blocks/util/abortable_share_replay.ts';
import { runAbortable } from '../blocks/util/run_abortable.ts';
import type { DBViewMetadata } from '../db/db_view_metadata.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type { MergedDocument } from '../document/merged_document.ts';
import { tupleToParams } from './tuple_to_params.ts';
import type { FrameStore } from './frame_store.ts';
import type { FrameTree } from './frame_tree.ts';
import { ViewLookupHost } from './view_lookup_host.ts';
import { encodeFrameIdSegments, parseFrameId, isRouteText } from './frame_id.ts';
import { resolveLinkTargetText } from './link_target.ts';
import {
  inheritedSegmentCount,
  parseDynamicSegment,
  substituteRouteParams,
} from './route_segment.ts';
import {
  DEFAULT_CATALOG_TIME_BOUND,
  type CatalogTimeBound,
  type FrameEntry,
  type FrameSearchEmission,
  type NavigableEntry,
  type FrameSearchOptions,
} from './frame_store_types.ts';

/**
 * The query-independent listing: navigable entries and frame routes for
 * enumerating branches without pages. {@link FrameCatalog.find} filters/expands this per query.
 */
interface FrameListing {
  /** Frame routes, including sources without pages, nearest to the root first. */
  frameIds: string[];
  /** Directly-navigable frames — frame ids, no `{Name}` segment. */
  direct: FrameEntry[];
  /** Parameterized patterns — ids with `{Name}` segments, expanded per query. */
  parameterized: FrameEntry[];
  /**
   * Pages inside `+` layers, under their layer routes (`+/detections`).
   * Navigation lists them under a host, including pages without a frame below
   * `+`. Search leaves them out. Those pages render over their host's view.
   */
  inherited: NavigableEntry[];
}

/** Parameterized entries that share a view source and route param names. */
interface ParameterizedGroup {
  viewSourceId: string;
  entries: FrameEntry[];
}

/** Lookups over a view bound to a shared scope. */
interface ScopedAutocomplete {
  metadata: DBViewMetadata;
  /** Values of the scope's compared params, keyed by column. */
  equals: Readonly<Record<string, string>>;
}

/**
 * The node host of the catalog lookups over one listed frame tree. It owns
 * the view instances that the lookups discover and the cache of their
 * metadata.
 */
class CatalogLookupHost extends ViewLookupHost {
  /**
   * The view metadata of the parameterized frame expansions. This is a cache.
   * Its key is the view source ID and the scope ID, and its bound is the
   * view sources and scopes that the lookups of the listed tree read. A
   * failed lookup removes its entry and leaves no view instance on the host.
   * The view instances of the entries are disposed with the host.
   */
  readonly autocompletes = new Map<string, Promise<ScopedAutocomplete>>();
}

/**
 * Searches workspace frames and expands parameterized route patterns into
 * matching instances. Dispose the catalog when its owner is torn down, before
 * the frame store.
 */
export class FrameCatalog implements Disposable {
  private readonly frameStore: FrameStore;
  /** Database engine used to expand parameterized frames. */
  private readonly engine: DBEngine;
  /** Frame listing derived from the current frame tree. */
  private readonly listing$: Observable<FrameListing>;
  /**
   * The node host of the lookups over the listed tree, in a leased entry. A
   * lookup holds a lease while it reads a view instance. The catalog retires
   * the entry when the tree is replaced and at its own disposal, so the
   * instances are disposed once the lookups in flight have ended. `null`
   * until the first lookup after that.
   */
  private lookups: NodeHostEntry<CatalogLookupHost> | null = null;
  /** Cached route params of parameterized ids, cleared when {@link lookups} is retired. */
  private readonly routeParamsById = new Map<string, Promise<FrameParam[]>>();
  /** Tree the cached lookups were built against; see the constructor. */
  private listedTree: FrameTree | null = null;

  constructor(frameStore: FrameStore, engine: DBEngine) {
    this.frameStore = frameStore;
    this.engine = engine;
    this.listing$ = frameStore.frameTree$.pipe(
      switchMap((tree) => {
        // A reloaded tree may carry edited frame/import definitions, so the
        // cached lookups (holding view nodes) are stale — drop them
        // all; they rebuild lazily on the next expansion. Keyed on the tree
        // itself: `listing$` is ref-counted, so it re-runs whenever it goes
        // cold and warm again, and resolving every view again for a subscriber
        // coming back to an unchanged workspace is pure waste.
        if (tree !== this.listedTree) {
          this[Symbol.dispose]();
          this.listedTree = tree;
        }
        return from(this.buildListing(tree));
      }),
      abortableShareReplay(),
    );
  }

  /**
   * Retires the node host of the cached lookups and drops the cached route
   * params. A lookup after the call builds a new host, so the catalog stays
   * usable when a replayed effect cleanup disposes it.
   */
  [Symbol.dispose](): void {
    this.lookups?.retire();
    this.lookups = null;
    this.routeParamsById.clear();
  }

  /** The entry of the node host of the lookups over the listed tree, which a lookup leases. */
  private lookupHost(): NodeHostEntry<CatalogLookupHost> {
    return (this.lookups ??= new NodeHostEntry(new CatalogLookupHost(this.frameStore)));
  }

  /**
   * Returns view metadata and bound-param filters for lookups under a shared
   * scope. `host` owns the view instance and caches the result, and the
   * caller holds a lease on its entry until it has read the metadata.
   */
  private getAutocomplete(
    host: CatalogLookupHost,
    viewSourceId: string,
    scopeId = viewSourceId,
  ): Promise<ScopedAutocomplete> {
    const key = JSON.stringify([viewSourceId, scopeId]);
    let pending = host.autocompletes.get(key);
    if (pending === undefined) {
      let equals: Readonly<Record<string, string>> = {};
      pending = host
        .discover(this.engine, async () => {
          const shared = await this.frameStore.resolveSharedView(viewSourceId, scopeId);
          equals = shared.equals;
          return shared.view;
        })
        .then((instance) => ({ metadata: this.engine.metadata(instance), equals }));
      pending.catch(() => host.autocompletes.delete(key));
      host.autocompletes.set(key, pending);
    }
    return pending;
  }

  /**
   * The frames matching the latest query, as a stream of **cumulative,
   * append-only** {@link FrameSearchEmission}s: direct matches emit
   * immediately, then each parameterized lookup appends its instances as it
   * resolves — earlier emissions never reorder — with `pending` staying `true`
   * until the last lookup settles, so a caller can keep a searching indicator
   * on while more results may still arrive. While subscribed the derived
   * {@link listing$} is held warm (built once), so each query change re-runs
   * only the in-memory filter plus the parameterized expansion; a tree reload
   * re-emits with the rebuilt listing. Each query supersedes the previous via
   * `switchMap`, which aborts the prior expansion's in-flight engine lookups
   * (see {@link runAbortable}) — there is no signal for the caller to thread.
   *
   * See {@link searchListing$} for the matching rules and emission order.
   *
   * `timeBound$` bounds parameterized-instance expansion to a time window,
   * re-resolved to an absolute range at each emission so a `'relative'` window
   * tracks wall-clock as the user types; widening it (e.g. to `'unbounded'`)
   * re-runs the search. Defaults to {@link DEFAULT_CATALOG_TIME_BOUND}.
   *
   * `options.debounceMs` debounces the query-dependent expansion: each input
   * change supersedes the previous via `switchMap`, which **immediately aborts**
   * an in-flight expansion (cancelling its DB lookups at once) and **restarts**
   * the debounce timer, so the next lookup fires only after the input settles.
   * The empty/direct case never touches the DB, so it is never delayed.
   * Defaults to `0` (no debounce) — pass the raw query stream and a delay to get
   * cancel-immediately-debounce-next behaviour.
   */
  search$(
    query$: Observable<string>,
    timeBound$: Observable<CatalogTimeBound> = of(DEFAULT_CATALOG_TIME_BOUND),
    options: { debounceMs?: number } = {},
  ): Observable<FrameSearchEmission> {
    const debounceMs = options.debounceMs ?? 0;
    return combineLatest([this.listing$, query$, timeBound$]).pipe(
      switchMap(([listing, query, timeBound]) => {
        const run = () => this.searchListing$(listing, query, resolveCatalogWindow(timeBound));
        // Direct (empty-query) matches are in-memory, so never delay them; only
        // the DB-touching expansion is debounced. `switchMap` above has already
        // torn down (and aborted) the prior emission's work, so a superseding
        // keystroke cancels the running lookup before this timer even elapses.
        return debounceMs <= 0 || query.trim() === ''
          ? run()
          : timer(debounceMs).pipe(switchMap(run));
      }),
    );
  }

  /**
   * One-shot form of {@link search$}: the *final* cumulative result for
   * `query` against the current tree (every expansion resolved). Honors
   * `options.signal` — aborting yields an empty result and cancels the
   * in-flight lookups. Without a standing {@link search$} subscriber this
   * rebuilds the listing for the call; for repeated reads, subscribe
   * {@link search$}.
   */
  async find(query: string, options: FrameSearchOptions): Promise<FrameEntry[]> {
    const { signal } = options;
    if (signal.aborted) {
      return [];
    }

    const listing = await firstValueFrom(this.listing$);
    if (signal.aborted) {
      return [];
    }

    const window = resolveCatalogWindow(options.timeBound ?? DEFAULT_CATALOG_TIME_BOUND);
    // `searchListing$` always emits at least once, so `last()` cannot error on
    // an empty completion; racing the abort event tears the stream down — and
    // its in-flight lookups — the moment the caller cancels.
    return firstValueFrom(
      race(
        this.searchListing$(listing, query, window).pipe(
          last(),
          map((emission) => emission.entries),
        ),
        fromEvent(signal, 'abort').pipe(map((): FrameEntry[] => [])),
      ),
    );
  }

  /**
   * Every navigable frame in the workspace — parameterized patterns included,
   * unexpanded — with its definition.
   *
   * This is the listing {@link search$} filters, before any per-query DB
   * expansion: use it to answer *which routes exist* (and what they are
   * called), as opposed to which ones match a query. Parameterized patterns are
   * absent from an empty-query `search$` because expanding them into instances
   * costs a lookup per group; naming them costs nothing, since the listing has
   * already read every frame and page document and dropped the data-only ones.
   *
   * Shares the built listing with every other subscriber and re-emits on a
   * frame-tree reload.
   */
  get navigable$(): Observable<NavigableEntry[]> {
    return this.listing$.pipe(
      map(({ direct, parameterized, inherited }) => [...direct, ...parameterized, ...inherited]),
    );
  }

  /**
   * Enumerates a nav branch on demand, including inherited routes. `sourceId`
   * names the node's source route. `scopeId` is the frame
   * text with ancestor parameters bound and the branch parameter unresolved.
   * Only unresolved parameters are enumerated. Search excludes inherited routes.
   */
  async instances(
    routeId: string,
    options: FrameSearchOptions & { sourceId: string; scopeId: string },
  ): Promise<Record<string, string>[]> {
    const unbound = parseFrameId(options.scopeId)
      .filter(isRouteText)
      .flatMap((segment) => {
        const name = parseDynamicSegment(segment);
        return name === null ? [] : [name];
      });
    const names = paramNames(routeId).filter((name) => unbound.includes(name));
    if (names.length === 0 || options.signal.aborted) {
      return [];
    }
    const listing = await firstValueFrom(this.listing$);
    const source = resolveInstanceSource(listing, options.sourceId);
    if (source === null || options.signal.aborted) {
      return [];
    }
    const suffix = source.slice(options.sourceId.length);
    const scopeId = `${options.scopeId}${suffix}`;
    const plan = await this.frameStore.resolveRoutePlan(scopeId);
    if (options.signal.aborted) {
      return [];
    }
    const lookups = this.lookupHost();
    using _lease = lookups.lease();
    const { metadata, equals } = await this.getAutocomplete(
      lookups.value,
      plan.viewSourceId,
      scopeId,
    );
    if (options.signal.aborted) {
      return [];
    }
    const columns = new Map(plan.params.map((param) => [param.name, param.column]));
    const params = names.map((name) => ({ name, column: columns.get(name) ?? name }));
    const tuples = await metadata.values({
      fields: params.map((param) => param.column),
      equals,
      value: '',
      match: 'substring',
      timerange: resolveCatalogWindow(options.timeBound ?? DEFAULT_CATALOG_TIME_BOUND),
      signal: options.signal,
    });
    const concreteIds = new Set(listing.direct.map((entry) => entry.id));
    return tuples.flatMap((tuple) => {
      const values = tupleToParams(tuple, params);
      if (
        values === null ||
        concreteIds.has(
          encodeFrameIdSegments(resolveLinkTargetText(options.scopeId, values).segments),
        )
      ) {
        return [];
      }
      return [values];
    });
  }

  /**
   * Filters and expands a built {@link FrameListing} for `query`, streamed as
   * cumulative, append-only lists in two phases:
   *
   * 1. **Direct** (in-memory, emitted immediately): concrete frames — no
   *    `{Name}` segments — whose id or title contains `query`
   *    (case-insensitive), sorted by id. An empty query returns all of them
   *    and ends here.
   * 2. **Parameterized** (one DB lookup per group, appended as each resolves):
   *    each frame yields one {@link FrameEntry} per distinct param tuple whose
   *    value contains `query` (case-insensitive substring). An expanded
   *    instance is dropped
   *    when a concrete frame already owns its id (a constant override like
   *    `services/checkout` shadowing `services/{ServiceName}` wins). A
   *    lookup's instances sort by route first, then frame id, so one
   *    frame's instances stay adjacent — the display-group unit — while
   *    lookups append in resolution order, never reordering earlier emissions.
   *    Every lookup's completion emits (an empty one appends nothing but still
   *    advances `pending`), and the final one settles `pending` to `false`.
   *
   * Each entry carries the route, the frame definition, and the resolved
   * `params`; a caller maps it to a navigation target via
   * `buildRouteHref(id, params)` and a label via
   * `renderFrameTitle(definition.title, params)`.
   *
   * `window`, when set, bounds the expansion lookups to that absolute time
   * range (tables without a timestamp are unfiltered); `undefined` is
   * unbounded. Cancellation is subscription teardown — unsubscribing aborts
   * every in-flight lookup (see {@link runAbortable}).
   */
  private searchListing$(
    listing: FrameListing,
    query: string,
    window: AbsoluteTimerange | undefined,
  ): Observable<FrameSearchEmission> {
    const { direct, parameterized } = listing;
    const value = query.trim();
    const needle = value.toLowerCase();
    const directMatches = (
      needle === ''
        ? [...direct]
        : direct.filter(
            (entry) =>
              entry.id.toLowerCase().includes(needle) || entry.title.toLowerCase().includes(needle),
          )
    ).sort((a, b) => byName(a.id, b.id));

    if (needle === '') {
      return of({ entries: directMatches, pending: false });
    }

    // Frame ids a constant override already owns — an expanded instance
    // routing to one of these would mislabel the override's page.
    const concreteIds = new Set(direct.map((entry) => substituteParams(entry.id, {})));
    // Coalesce entries that share a view source + columns into one lookup, so
    // N pages over one parameterized frame cost one DB query, not N.
    const groups = new Map<string, ParameterizedGroup>();
    for (const entry of parameterized) {
      const key = `${entry.viewSourceId}\u0000${paramNames(entry.id).join(',')}`;
      const group = groups.get(key);
      if (group === undefined) {
        groups.set(key, { viewSourceId: entry.viewSourceId, entries: [entry] });
      } else {
        group.entries.push(entry);
      }
    }

    const total = groups.size;
    return concat(
      of({ entries: directMatches, pending: total > 0 }),
      merge(
        ...[...groups.values()].map((group) =>
          runAbortable((signal) => this.expandGroup(group, value, concreteIds, window, signal)),
        ),
      ).pipe(
        // In-place sort is safe: `expandGroup` builds a fresh array per lookup.
        map((instances) => instances.sort(byGroupOrder)),
        scan(
          (state, instances) => ({
            entries: instances.length === 0 ? state.entries : [...state.entries, ...instances],
            settled: state.settled + 1,
          }),
          { entries: directMatches, settled: 0 },
        ),
        map(({ entries, settled }) => ({ entries, pending: settled < total })),
      ),
    );
  }

  /**
   * Expands one {@link ParameterizedGroup} into its concrete instances whose
   * param values contain `value` (case-insensitive substring). Compiles the
   * shared view once and asks the engine for distinct tuples of the param
   * columns (bounded to `window` when set) a single time, then emits one
   * {@link FrameEntry} per (entry, tuple) — so multiple pages over one
   * parameterized frame share the lookup. Tuples whose frame id a constant
   * override (`concreteIds`) owns are dropped per entry. A lookup failure yields
   * `[]` for the whole group rather than failing the listing.
   */
  private async expandGroup(
    group: ParameterizedGroup,
    value: string,
    concreteIds: ReadonlySet<string>,
    window: AbsoluteTimerange | undefined,
    signal: AbortSignal,
  ): Promise<FrameEntry[]> {
    const { viewSourceId, entries } = group;
    const lookups = this.lookupHost();
    using _lease = lookups.lease();
    try {
      // Equal view sources and param names resolve to equal declaring frames
      // and columns.
      const [{ metadata }, groupParams] = await Promise.all([
        this.getAutocomplete(lookups.value, viewSourceId),
        this.routeParams(entries[0]!.id),
      ]);
      const tuples = await metadata.values({
        fields: groupParams.map((param) => param.column),
        value,
        match: 'substring',
        timerange: window,
        signal,
      });

      const instances: FrameEntry[] = [];
      for (const tuple of tuples) {
        const params = tupleToParams(tuple, groupParams);
        if (params === null) {
          continue;
        }
        for (const entry of entries) {
          if (concreteIds.has(substituteParams(entry.id, params))) {
            continue;
          }
          instances.push({ ...entry, params });
        }
      }
      return instances;
    } catch {
      return [];
    }
  }

  /**
   * Loads every navigable target in `tree` — frames with a page and standalone
   * pages — and splits them by navigability. A target is directly navigable when
   * its id binds no `{Name}` segment; otherwise it addresses a family of
   * instances and is expanded per query in {@link searchListing$}. Pages inside
   * `+` layers are kept apart, because they are reached through a host route.
   */
  private async buildListing(tree: FrameTree): Promise<FrameListing> {
    const pageIds = [
      ...new Set(
        [...tree.entries.values()]
          .filter((entry) => entry.path.endsWith('.page.json'))
          .map((entry) => pathToPageId(entry.path)),
      ),
    ];
    const { routed, inherited } = await this.loadFrameEntries(pageIds);

    const direct: FrameEntry[] = [];
    const parameterized: FrameEntry[] = [];
    for (const entry of routed) {
      (paramNames(entry.id).length === 0 ? direct : parameterized).push(entry);
    }
    const frameIds = [
      ...new Set(
        [...tree.entries.keys()]
          .filter((path) => path.endsWith('.frame.json'))
          .map(pathToFrameDocumentId),
      ),
    ]
      .map((id) => ({ id, depth: id.split('/').length }))
      .sort((a, b) => a.depth - b.depth || a.id.localeCompare(b.id))
      .map(({ id }) => id);
    return { direct, parameterized, inherited, frameIds };
  }

  /**
   * The route params of a parameterized id, in path order, each with the
   * column its declaring frame compares it to. Cached per id until the tree
   * reloads; a failed plan is dropped so the next lookup retries it.
   */
  private routeParams(routeId: string): Promise<FrameParam[]> {
    let pending = this.routeParamsById.get(routeId);
    if (pending === undefined) {
      pending = this.frameStore.resolveRoutePlan(routeId).then(({ params }) => {
        const columns = new Map(params.map((param) => [param.name, param.column]));
        // A segment no frame declares fails route validation. Until a frame
        // declares it, its param is compared to the column of its own name.
        return paramNames(routeId).map((name) => ({ name, column: columns.get(name) ?? name }));
      });
      pending.catch(() => this.routeParamsById.delete(routeId));
      this.routeParamsById.set(routeId, pending);
    }
    return pending;
  }

  /**
   * Builds one entry per page and one per section in `routes.children`, split
   * into routed and inherited entries. A routed entry contains the frame
   * hosting its route, and a routed page without a host frame is omitted. An
   * inherited entry is a page inside a `+` layer. It is listed whether or
   * not a frame sits below `+`; a page without one renders over its host's view.
   */
  private async loadFrameEntries(
    pageIds: string[],
  ): Promise<{ routed: FrameEntry[]; inherited: NavigableEntry[] }> {
    const pageDocs = await Promise.all(
      pageIds.map(async (id) => [id, await this.frameStore.tryGetPageDocument(id)] as const),
    );

    const routed = new Map<string, FrameEntry>();
    const inherited = new Map<string, NavigableEntry>();
    for (const [id, document] of pageDocs) {
      if (document == null) {
        continue;
      }
      if (inheritedSegmentCount(id) > 0) {
        addPageEntries(inherited, id, pageEntries(id, document, {}));
        continue;
      }
      const viewSourceId = this.frameStore.getRouteHost(id)?.frameDocumentId;
      if (viewSourceId !== undefined) {
        addPageEntries(routed, id, pageEntries(id, document, { viewSourceId }));
      }
    }

    return { routed: [...routed.values()], inherited: [...inherited.values()] };
  }
}

/**
 * Returns the entries of the page at `id`: the page and each section in
 * `routes.children`, each with the `fields` of the page's listing.
 */
function pageEntries<T extends object>(
  id: string,
  document: MergedDocument<'page_definition'>,
  fields: T,
): (NavigableEntry & T)[] {
  const { definition } = document;
  // A page document parses without validating, so an authored file can reach
  // here with no title. Listing it under its id keeps the route findable,
  // and opening it reports the schema error.
  const { title, icon } = definition;
  // A section renders against its page's view source, so it borrows the
  // same frame rather than resolving one of its own.
  return [
    {
      id,
      title: title ?? id,
      icon: icon === undefined ? undefined : resolvedIcon(icon, document.path),
      ...fields,
    },
    ...Object.entries(definition.routes?.children ?? {}).map(([key, section]) => ({
      id: `${id}/${key}`,
      title: section.title ?? key,
      ...fields,
    })),
  ];
}

/**
 * The page's icon with each file path resolved against the page at
 * `pagePath`, or `undefined` when a path leaves the workspace. Navigation then
 * shows the default glyph.
 */
function resolvedIcon(icon: IconSource, pagePath: string): IconSource | undefined {
  try {
    return mapIconFiles(icon, (file) => resolveAuthoredPath(file, pagePath));
  } catch (error) {
    if (WorkspacePathError.is(error)) {
      return undefined;
    }
    throw error;
  }
}

/**
 * Adds the entries of the page at `pageId` to `listed`. The page's own entry
 * replaces a section listed under its id; a section keeps an entry already
 * listed under its id, because a file defining a route at that id serves the
 * path, the same precedence `matchRouteOrSection` applies.
 */
function addPageEntries<T extends NavigableEntry>(
  listed: Map<string, T>,
  pageId: string,
  entries: readonly T[],
): void {
  for (const entry of entries) {
    if (entry.id === pageId || !listed.has(entry.id)) {
      listed.set(entry.id, entry);
    }
  }
}

/**
 * Resolves a {@link CatalogTimeBound} to an absolute window. A relative window
 * re-resolves against the current wall-clock so it tracks "now" at each call; an
 * absolute window is used verbatim. `'unbounded'` yields `undefined` — no time
 * filter.
 */
function resolveCatalogWindow(bound: CatalogTimeBound): AbsoluteTimerange | undefined {
  if (bound === 'unbounded') {
    return undefined;
  }
  return isRelativeTimerange(bound) ? resolveRelativeTimerange(bound.from, bound.to) : bound;
}

/** Returns a listed route or a page-less frame whose view can enumerate the branch. */
function resolveInstanceSource(listing: FrameListing, routeId: string): string | null {
  const entries = [...listing.direct, ...listing.parameterized, ...listing.inherited];
  const own = entries.find((entry) => entry.id === routeId);
  if (own !== undefined) {
    return own.id;
  }
  const prefix = `${routeId}/`;
  const descendant = entries.find((entry) => entry.id.startsWith(prefix));
  if (descendant !== undefined) {
    return descendant.id;
  }
  return (
    listing.frameIds.find(
      (id) =>
        id === routeId ||
        (id.startsWith(prefix) && inheritedSegmentCount(id) === inheritedSegmentCount(routeId)),
    ) ?? null
  );
}

/**
 * The param names of a frame id, in path order — the names of its `{Name}`
 * route segments (`services/{ServiceName}` → `['ServiceName']`). Empty for a
 * frame id.
 */
function paramNames(routeId: string): string[] {
  return routeId.split('/').flatMap((segment) => {
    const name = parseDynamicSegment(segment);
    return name === null ? [] : [name];
  });
}

/**
 * Substitutes `params` into a frame id's `{Name}` segments, yielding the
 * frame id (`services/{ServiceName}` + `{ ServiceName: 'checkout' }`
 * → `services/checkout`). Every dynamic segment must be bound.
 *
 * Encoded per segment, so this is a faithful *identity*: without it a value
 * containing a `/` collides with a differently-parameterized instance that
 * happens to join to the same string, and the loser is silently dropped as a
 * duplicate.
 */
function substituteParams(routeId: string, params: Record<string, string>): string {
  return encodeFrameIdSegments(substituteRouteParams(routeId, params)!);
}

/** The frame id an entry resolves to — its sort identity. */
function instanceKey(entry: FrameEntry): string {
  return substituteParams(entry.id, entry.params ?? {});
}

function byName(a: string, b: string): number {
  return a.localeCompare(b);
}

/**
 * Order within one lookup's expansion: route first — so one frame's
 * instances stay adjacent, forming the display-group unit — then concrete
 * frame id within the frame.
 */
function byGroupOrder(a: FrameEntry, b: FrameEntry): number {
  return byName(a.id, b.id) || byName(instanceKey(a), instanceKey(b));
}
