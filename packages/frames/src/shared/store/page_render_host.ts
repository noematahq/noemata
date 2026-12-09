import type { Observable } from 'rxjs';
import type { FileContents } from '@noemata/cwd/file_system';
import { pathToFileId } from '@noemata/frames-store/get_frame_paths.ts';
import type { InternedMark } from '@noemata/sql/interned_mark.ts';
import { NodeHost } from '@noemata/std/node_host.ts';
import { NodeHostEntry, type NodeHostLease } from '@noemata/std/node_host_entry.ts';
import type { WorkspaceCatalogs } from '../catalog/workspace_catalogs.ts';
import type { CommandRunner } from '../commands/command_runner.ts';
import type { DBEngine } from '../db/db_engine.ts';
import type {
  FrameResolver,
  PageResolution,
  PageRuntime,
  PageRuntimeLease,
  TemplateFilesResolution,
} from '../db/frame_resolver.ts';
import { frameRuntime, type FrameRuntime } from '../db/frame_runtime.ts';
import type { FrameRuntimeRoute } from '../db/frame_runtime_route.ts';
import { PageInstanceNode, unresolvedPageInstance } from '../document/page_instance_node.ts';
import { STANDALONE_DOCUMENT } from '../document/standalone_document.ts';
import { createTemplateRegistry } from '../templates/template_registry.ts';
import { emptyViewInstance, ViewInstanceNode } from '../view/model/view_instance_node.ts';
import type { FrameStore, ResolvedPageRoute } from './frame_store.ts';
import type { StoreNodeHost } from './store_node_host.ts';

/** The number of route entries a {@link PageRenderHost} keeps in service. */
export const ROUTE_CACHE_LIMIT = 32;

/** What a cache entry of a {@link PageRenderHost} records to tell when it is stale. */
interface RevisionTagged {
  /**
   * The {@link FrameStore.getRouteRevision} key of the entry: the requested
   * route or path until the store resolved it, and the matched path of the
   * leaf afterwards.
   */
  routeId: string;
  /** The revision of {@link routeId} when the entry was built. */
  revision: number;
}

/** An entry of a document cache of a {@link PageRenderHost}. */
interface DocumentEntry<T> extends RevisionTagged {
  readonly resolution: Promise<T>;
}

/**
 * The value of a route cache entry: the runtime of one route. Disposing the
 * value disposes the page instance and the view instance that the host built
 * for the runtime, and releases the lease that the entry holds on the store
 * entry of the route's view node.
 */
interface RouteRuntime extends RevisionTagged, Disposable {
  /** Settles once the store resolved the route and the engine discovered the tables of its view. */
  readonly runtime: Promise<PageRuntime>;
  /** The runtime that {@link runtime} resolved to; `null` while the route resolves and after a failed resolve. */
  settled: PageRuntime | null;
  /** The page instance of the runtime, which holds its view instance; `null` while the store resolves the route. */
  page: PageInstanceNode<FrameRuntimeRoute> | null;
}

/**
 * The lease that {@link PageRenderHost.resolve} returns. It reads the runtime
 * from the route entry, which drops its value when it is disposed, so a lease
 * that its holder keeps after the disposal of the host retains no node.
 */
class RouteRuntimeLease implements PageRuntimeLease {
  readonly #entry: NodeHostEntry<RouteRuntime>;
  readonly #lease: NodeHostLease;

  /** `lease` is a lease on `entry`, whose runtime has settled. */
  constructor(entry: NodeHostEntry<RouteRuntime>, lease: NodeHostLease) {
    this.#entry = entry;
    this.#lease = lease;
  }

  /** @throws {NodeHostDisposedError} when the entry is disposed. */
  get runtime(): PageRuntime {
    const { settled } = this.#entry.value;
    if (settled === null) {
      throw new TypeError('A route entry grants a runtime lease once its runtime settled.');
    }
    return settled;
  }

  [Symbol.dispose](): void {
    this.#lease[Symbol.dispose]();
  }
}

/** A cache key for a params record that does not depend on the order of its keys. */
function paramsKey(params: Record<string, string> | undefined): string {
  if (!params) {
    return '';
  }
  return Object.keys(params)
    .sort()
    .map((name) => `${name}=${params[name]}`)
    .join('&');
}

/**
 * The node host of the page renders of one frame store on one engine. It
 * resolves routes into runtimes, owns the page instance and the view instance
 * of each resolved route, and owns the instance of the empty view that its
 * standalone runtimes read. It is the {@link FrameResolver} of its renders.
 *
 * An app session creates one host and shares it among its render surfaces. A
 * CLI render and a test declare one with `using`. Disposing the host disposes
 * every instance node it built, whether or not a lease is open.
 */
export class PageRenderHost extends NodeHost implements FrameResolver, StoreNodeHost {
  readonly store: FrameStore;
  /** The engine that plans and runs the queries of every runtime the host resolves. */
  readonly engine: DBEngine;
  readonly commands: CommandRunner | null;
  readonly catalogs: WorkspaceCatalogs;
  readonly fileChanges$: Observable<ReadonlySet<string>>;
  /** See {@link emptyView}; `null` before the first read and after the disposal of the host. */
  #emptyView: ViewInstanceNode | null = null;

  /**
   * The route cache. Key: the requested route path and its params. Bound:
   * {@link ROUTE_CACHE_LIMIT} entries in service; a resolve past the bound
   * retires the entry that was resolved least recently. A store update also
   * retires each entry whose route revision changed, and a failed resolve
   * retires its entry.
   *
   * A retired entry leaves the map at once, so the next resolve of its key
   * builds a new entry. Its page instance and view instance are disposed when
   * the last lease on the entry is released ({@link PageRuntimeLease}), so a
   * retired entry that a mounted frame still reads stays alive outside the
   * bound until that frame releases it. An entry holds a lease on the store
   * entry of its view node (`FrameStore.leaseView`) until it is disposed, so
   * the store does not dispose the view node under that frame.
   */
  readonly #routes = new Map<string, NodeHostEntry<RouteRuntime>>();
  /**
   * The cache of pages resolved without a view. Key: the route path. Bound:
   * the routes of the workspace that render a page. A store update removes
   * each entry whose route revision changed, and a failed resolve removes its
   * entry. An entry holds a document and a template registry, and no instance
   * node.
   */
  readonly #pages = new Map<string, DocumentEntry<PageResolution>>();
  /**
   * The cache of the template files of notebooks. Key: the notebook's
   * workspace path. Bound: the Markdown files of the workspace. Entries leave
   * as the entries of {@link #pages} do.
   */
  readonly #notebooks = new Map<string, DocumentEntry<TemplateFilesResolution>>();
  /**
   * The cache of template files loaded for lazy template uses. Key: the
   * workspace path of the template file. Bound: the template files of the
   * workspace. Entries leave as the entries of {@link #pages} do.
   */
  readonly #templateFiles = new Map<string, DocumentEntry<TemplateFilesResolution>>();
  /**
   * Detaches the host from the store. `null` until the first resolve: a
   * host without an entry has nothing to retire and no instance node built
   * on the store, so a host that never resolved is not attached.
   */
  #detach: (() => void) | null = null;
  /**
   * The retired route entries on which a lease was open when the host
   * retired them. A mounted frame still reads their instances, so
   * {@link markEntries} passes them. Its bound is the open leases on retired
   * entries. An entry leaves when its value is disposed, which is when its
   * last lease is released, and all leave at the disposal of the host.
   */
  readonly #retiredLeased = new Set<NodeHostEntry<RouteRuntime>>();
  /**
   * Whether an owner left the host since the latest {@link storeUpdated}: the
   * host disposed a route entry at an update, at an eviction past the cache
   * limit or at the release of the last lease on a retired entry, or a hosted
   * node dropped a kept value.
   */
  #retirements = false;

  /**
   * `commands` runs `@expr/command`, or is `null` on a host without a command
   * registry.
   */
  constructor(store: FrameStore, engine: DBEngine, commands: CommandRunner | null) {
    super();
    this.store = store;
    this.engine = engine;
    this.commands = commands;
    this.catalogs = store;
    this.fileChanges$ = store.fileChanges$;
  }

  /**
   * The instance of the empty view: what a standalone runtime compiles
   * against, and what a caller without a frame passes to
   * {@link DBEngine.discover}. The host builds one at the first read and
   * disposes it with itself.
   * @throws {NodeHostDisposedError} when the host is disposed.
   */
  get emptyView(): ViewInstanceNode {
    if (this.#emptyView === null) {
      this.owning();
      this.#emptyView = emptyViewInstance(this);
    }
    return this.#emptyView;
  }

  /**
   * Attaches the host to the store before the host keeps its first entry.
   * @throws {NodeHostDisposedError} when the host is disposed.
   */
  #watchStore(): void {
    this.owning();
    this.#detach ??= this.store.attachNodeHost(this);
  }

  /** See `NodeHost.keptValueDropped`: {@link storeUpdated} reports the drop at the next update. */
  override keptValueDropped(): void {
    this.#retirements = true;
  }

  /** See `StoreNodeHost.storeUpdated`. */
  storeUpdated(): boolean {
    this.#removeStaleEntries();
    const retirements = this.#retirements;
    this.#retirements = false;
    return retirements;
  }

  /**
   * See `StoreNodeHost.markEntries`. The documents of the three document
   * caches are documents of the store, which the store passes to the mark.
   */
  markEntries(mark: InternedMark): void {
    if (this.#emptyView !== null) {
      mark.node(this.#emptyView);
    }
    for (const entry of this.#routes.values()) {
      mark.value(entry.value.page);
    }
    for (const entry of this.#retiredLeased) {
      if (!entry.disposed) {
        mark.value(entry.value.page);
      }
    }
  }

  readFile(path: string): Promise<FileContents> {
    return this.store.read(path);
  }

  /**
   * The runtime of the route with a lease on its cache entry. Resolves of one
   * route and params share one entry while it is in service.
   * @throws {NodeHostDisposedError} when the host is disposed.
   */
  resolve(routeId: string, params?: Record<string, string>): Promise<PageRuntimeLease> {
    this.#watchStore();
    const key = `${routeId}\0${paramsKey(params)}`;
    const entry = this.#routes.get(key) ?? this.#loadRoute(key, routeId, params);
    // Map iteration follows insertion order, so the first key is the least recently resolved.
    this.#routes.delete(key);
    this.#routes.set(key, entry);
    if (this.#routes.size > ROUTE_CACHE_LIMIT) {
      const [oldestKey, oldest] = this.#routes.entries().next().value!;
      this.#retireRoute(oldestKey, oldest);
    }
    // The lease opens before the runtime settles, so an entry that is retired
    // while it resolves stays alive for this caller.
    const lease = entry.lease();
    return entry.value.runtime.then(
      () => new RouteRuntimeLease(entry, lease),
      (error: unknown) => {
        lease[Symbol.dispose]();
        throw error;
      },
    );
  }

  /** Same reuse as {@link resolve}, with one entry per route: a page has no params of its own. */
  resolvePage(routeId: string): Promise<PageResolution> {
    return this.#resolveDocument(this.#pages, routeId, routeId, async () => {
      const resolved = await this.store.resolvePage(routeId);
      return {
        routeId: resolved.matchedPath,
        resolution: {
          document: resolved.document,
          templateRegistry: createTemplateRegistry(resolved.document, resolved.contextDocuments),
        },
      };
    });
  }

  resolveNotebook(path: string): Promise<TemplateFilesResolution> {
    return this.#resolveTemplateFiles(this.#notebooks, path, () =>
      this.store.resolveNotebookTemplates(path),
    );
  }

  resolveTemplateFile(fileId: string): Promise<TemplateFilesResolution> {
    return this.#resolveTemplateFiles(this.#templateFiles, fileId, () =>
      this.store.resolveTemplateFile(fileId),
    );
  }

  /** The store's revision signal of the route, which `@block/frame` folds into its resolve. */
  revision$(routeId: string): Observable<number> {
    return this.store.revision$(routeId);
  }

  /**
   * A runtime that is bound to no frame, over the host's instance of the
   * empty view. It lets a block run a query with no surrounding frame, such as
   * a cell of a notebook in the notebook panel: `@expr/query` compiles its SQL
   * against the empty view and executes it on the host's engine. Raw SQL over
   * physical tables works. The runtime has no view columns, scalars or
   * filters, and no time scoping.
   *
   * `path` is the path of the backing document, such as a notebook's file
   * path. It is the state key of the runtime's frame, so two standalone
   * runtimes do not share persisted state. The caller disposes the runtime's
   * page instance when it stops rendering under it.
   * @throws {NodeHostDisposedError} when the host is disposed.
   */
  standaloneRuntime(path: string): Promise<FrameRuntime<PageInstanceNode<null>>> {
    this.assertLive();
    return frameRuntime(
      this.engine,
      unresolvedPageInstance(
        {
          document: STANDALONE_DOCUMENT,
          view: this.emptyView,
          contextDocuments: [],
          route: null,
          stateKey: path,
        },
        this,
      ),
    );
  }

  protected override release(): void {
    this.#detach?.();
    this.#retiredLeased.clear();
    for (const entry of this.#routes.values()) {
      entry[Symbol.dispose]();
    }
    this.#routes.clear();
    this.#pages.clear();
    this.#notebooks.clear();
    this.#templateFiles.clear();
    this.#emptyView?.[Symbol.dispose]();
    this.#emptyView = null;
  }

  /** A new route entry under `key`, whose runtime settles once the store resolved the route. */
  #loadRoute(
    key: string,
    routeId: string,
    params: Record<string, string> | undefined,
  ): NodeHostEntry<RouteRuntime> {
    const { store } = this;
    // An edit during the resolve can leave the runtime built from files of
    // two trees, so the entry is retired when the epoch moved.
    const epochAtStart = store.getInvalidationEpoch();
    // `'unheld'` for the empty view, which has no view node.
    let resolvedView: NodeHostLease | 'unheld' = 'unheld';
    const build = async (): Promise<PageRuntime> => {
      for (;;) {
        const resolved = await store.resolveView(routeId, params);
        value.routeId = resolved.matchedPath;
        value.revision = store.getRouteRevision(resolved.matchedPath);
        if (store.getInvalidationEpoch() !== epochAtStart) {
          this.#retireRoute(key, entry);
        }
        // A host that was disposed during the resolve builds no instance node.
        this.assertLive();
        const { view } = resolved.page.invocation.parameterized;
        const lease = view === null ? 'unheld' : store.leaseView(view);
        // An update during the resolve retired the view node, so the store
        // resolves the route again. Each further pass follows such an update.
        if (lease === 'retired') {
          continue;
        }
        resolvedView = lease;
        value.page = this.#pageInstance(resolved.page);
        value.settled = await frameRuntime(this.engine, value.page);
        return value.settled;
      }
    };
    const value: RouteRuntime = {
      routeId,
      revision: store.getRouteRevision(routeId),
      runtime: build(),
      settled: null,
      page: null,
      [Symbol.dispose]: () => {
        // A retired entry with an open lease is disposed here, when its last lease is released.
        if (this.#retiredLeased.delete(entry)) {
          this.#retirements = true;
        }
        value.page?.[Symbol.dispose]();
        value.page?.view[Symbol.dispose]();
        if (resolvedView !== 'unheld') {
          resolvedView[Symbol.dispose]();
        }
      },
    };
    const entry = new NodeHostEntry(value);
    value.runtime.catch(() => this.#retireRoute(key, entry));
    return entry;
  }

  /** The page instance of a resolved route over a new view instance, both owned by this host. */
  #pageInstance(resolved: ResolvedPageRoute): PageInstanceNode<FrameRuntimeRoute> {
    const { invocation, ...facts } = resolved;
    return new PageInstanceNode(
      { ...facts, view: new ViewInstanceNode(invocation, null, this) },
      this,
    );
  }

  /** Takes `entry` out of service and out of the route cache when `key` still names it. */
  #retireRoute(key: string, entry: NodeHostEntry<RouteRuntime>): void {
    if (this.#routes.get(key) === entry) {
      this.#routes.delete(key);
    }
    entry.retire();
    if (entry.disposed) {
      this.#retirements = true;
    } else {
      this.#retiredLeased.add(entry);
    }
  }

  /** Retires or removes every entry whose route revision differs from the revision it was built at. */
  #removeStaleEntries(): void {
    const stale = (entry: RevisionTagged): boolean =>
      this.store.getRouteRevision(entry.routeId) !== entry.revision;
    for (const [key, entry] of this.#routes) {
      if (stale(entry.value)) {
        this.#retireRoute(key, entry);
      }
    }
    for (const entries of [this.#pages, this.#notebooks, this.#templateFiles]) {
      for (const [key, entry] of entries) {
        if (stale(entry)) {
          entries.delete(key);
        }
      }
    }
  }

  /**
   * The template files of the file at `path`, from `entries` while its entry
   * is in the cache and from `load` otherwise. The cache returns one
   * resolution per entry, so a reducer that resumes does not rebuild its
   * registry.
   */
  #resolveTemplateFiles(
    entries: Map<string, DocumentEntry<TemplateFilesResolution>>,
    path: string,
    load: () => Promise<TemplateFilesResolution['contextDocuments']>,
  ): Promise<TemplateFilesResolution> {
    const routeId = pathToFileId(path);
    return this.#resolveDocument(entries, path, routeId, async () => ({
      routeId,
      resolution: { contextDocuments: await load() },
    }));
  }

  /**
   * The resolution under `key` in `entries`, or a new entry that `load`
   * resolves. `load` returns the resolution and the revision key of the
   * resolved leaf.
   * @throws {NodeHostDisposedError} when the host is disposed.
   */
  #resolveDocument<T>(
    entries: Map<string, DocumentEntry<T>>,
    key: string,
    routeId: string,
    load: () => Promise<{ routeId: string; resolution: T }>,
  ): Promise<T> {
    this.#watchStore();
    const cached = entries.get(key);
    if (cached !== undefined) {
      return cached.resolution;
    }
    const { store } = this;
    const epochAtStart = store.getInvalidationEpoch();
    const remove = (): void => {
      if (entries.get(key) === entry) {
        entries.delete(key);
      }
    };
    const entry: DocumentEntry<T> = {
      routeId,
      revision: store.getRouteRevision(routeId),
      resolution: load().then((loaded) => {
        entry.routeId = loaded.routeId;
        entry.revision = store.getRouteRevision(loaded.routeId);
        if (store.getInvalidationEpoch() !== epochAtStart) {
          remove();
        }
        return loaded.resolution;
      }),
    };
    entry.resolution.catch(remove);
    entries.set(key, entry);
    return entry.resolution;
  }
}
