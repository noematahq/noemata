# Node hosts

Status: **steps H0 to H5 are built (2026-11-27); step H6 is not.** It follows
[`document-parsing-nodes.md`](document-parsing-nodes.md), which defines the node tiers, and it
uses the terms of [`query-vocabulary.md`](query-vocabulary.md).

## 1. Goal

Every node belongs to one host. The host owns the node and its caches, and releases them on
disposal. Instance nodes also own the values they retain.

The plan serves three purposes:

- **Memory per workflow and route has a named owner.** Measurements can establish retained bytes
  per workflow in a process running 6,000 workflows. A host releases a workflow's or route's
  memory when the workflow or route is no longer in use.
- **The frame store holds documents, definition nodes and resolved nodes.** A view instance, a
  workflow instance and a page instance belong to the process part that renders or runs them.
- **Nodes can be placed in shared memory.** Memory in a shared arena is released by an explicit
  call, so the ClickHouse AST can move to an arena that the SQL workers read only after every
  node has an owner that disposes it.

## 2. Where kept values are today

| Kept value                                                       | Owner today                                                                 | Bound                                                                                              | Released when                                                                                                 |
| ---------------------------------------------------------------- | --------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Module constants built with `q.cached`                           | The process interning table                                                 | The constants of the loaded modules                                                                | Never                                                                                                         |
| Interned nodes and syntaxes of a store's documents               | `FrameStore.interning`                                                      | No count bound                                                                                     | The release at a store update after an owner left (section 3); the table goes with its store                  |
| Documents and their definition nodes                             | `FrameStore`, one cache per file kind                                       | The files of the selection                                                                         | A file the entry read changes                                                                                 |
| Resolved connectors and resources files                          | `FrameStore`                                                                | The files of the selection                                                                         | A file the entry read changes                                                                                 |
| Workflows files with their `WorkflowNode`s                       | `FrameStore.workflowFiles`, leased entries                                  | The workflows files of the selection                                                               | The entry is retired when a file it read changes and disposed when its last lease is released; store disposal |
| `ViewNode` per frame                                             | `FrameStore.viewNodes`, leased entries                                      | The frames of the selection                                                                        | The entry is retired when a file it read changes and disposed when its last lease is released; store disposal |
| Resolved host route per host frame, with its view hash           | `FrameStore.hostRoutes`, by host frame ID                                   | The frames of the selection that host a workflows or resources file                                | A file the host route depends on changes, or a frame file is created or removed; store disposal               |
| `ParameterizedViewNode` per scope                                | `ViewNode.parameterize`                                                     | The route patterns that read the view                                                              | The view node is disposed                                                                                     |
| Relation bound to the values of a host route                     | `ParameterizedViewRelationNode.bound`                                       | The host frames that read the relation                                                             | The view node is disposed                                                                                     |
| `ResourceNode` per resolved entry                                | `ViewRelationNode.resources`                                                | The entries that name the relation                                                                 | The view node is disposed                                                                                     |
| `ViewInstanceNode` of a lookup or a command                      | `ViewLookupHost.#instances`, from the construction of the instance          | The views that the lookup reads                                                                    | A failed discovery; the lookup or the command ends                                                            |
| View metadata of the catalog's frame expansions                  | `CatalogLookupHost` of a `FrameCatalog`, by view source and scope           | The view sources and scopes of the listed tree                                                     | The frame tree is replaced or the catalog is disposed, and the last lookup in flight ends                     |
| `ViewInstanceNode` per host frame                                | `WorkflowRuntimeHost`, by host frame ID                                     | The host frames of the workflows it ran                                                            | The store drops the host route it was built from; host disposal                                               |
| Instances of the empty view                                      | Each node host, built at the first use                                      | One each, and a second one in a `WorkflowRuntimeHost` for the workflows files without a host frame | Host disposal                                                                                                 |
| `WorkflowInstanceNode`                                           | `WorkflowRuntimeHost`, by workflow ref                                      | One per workflow it ran                                                                            | Its workflow or view instance leaves; disposal                                                                |
| `PageRuntime` with its `PageInstanceNode` and `ViewInstanceNode` | Route cache of `PageRenderHost`                                             | 32 routes in service per host                                                                      | The entry is retired and its last lease released                                                              |
| Leases of a mounted frame reference on route cache entries       | `MountedFrameLeases` of `useResolvedFrame`                                  | Two runtimes: the rendered one and the one it replaced                                             | The adoption after the next one; unmount                                                                      |
| Page, notebook and template file resolutions                     | Document caches of `PageRenderHost`                                         | The routes and paths of the workspace                                                              | The store update that changes the route revision                                                              |
| Engine facts of a view instance                                  | `ViewInstanceNode.engineFacts`                                              | One entry, for the last driver                                                                     | A read with another driver                                                                                    |
| Prepared form of a statement (`PreparedStatement`)               | `InstanceStatement`                                                         | One entry                                                                                          | A compile with other reads replaces it; the table release whose mark does not reach it drops its fragments    |
| Template registry of a page                                      | `PageInstanceNode.templates`                                                | One per page instance                                                                              | The page instance is disposed                                                                                 |
| Retired entries with an open lease                               | `#retiredLeased` of `WorkflowRuntimeHost` and of `PageRenderHost`, by entry | The open leases on retired entries: the runs and the mounted frames that read a replaced instance  | The release of the last lease on the entry; host disposal                                                     |
| Workflow instances leased without a cache entry                  | `WorkflowRuntimeHost.#unkeptInstances`, by instance                         | The open leases of `leaseUnhosted` and `leaseBuilt`                                                | The release of the lease; host disposal                                                                       |
| Weak references to the attached node hosts                       | `FrameStore.nodeHosts`, by host                                             | The node hosts that read the store                                                                 | The host's disposal; the update or the mark after the host was collected; store disposal                      |
| Scope of a route pattern                                         | `FrameStore.routePatterns` (`RoutePatternEntry.built`), by route ID         | The route patterns that were resolved                                                              | A file of the pattern's scope chain changes; a failed build; store disposal                                   |

Two properties of this table motivate the plan:

- **The node hosts and the resolved tier of the frame store dispose their kept values.** The
  documents, the definition nodes, the resolved connectors and resources files and the interned
  nodes are released when a longer-lived object drops or replaces its reference.
- **Bounds are chosen per call site.** The app shares one `PageRenderHost` with a bound of 32
  routes among its three render surfaces. The workflow side has no count bound because the
  runtime host keeps one view instance per host frame.

## 3. Model

### Terms

- A **node host** owns nodes and caches and implements `Symbol.dispose`. "Host frame" means the
  frame at or above a workflows or resources file.
- A node host reads the nodes of the hosts above it in the tree of the section "Hosts". The code
  that creates a node host disposes it before the hosts whose nodes it reads. A host holds no
  reference to the hosts that read its nodes, and no host adopts another host.
- **A node references only nodes in the same host or a host above it in the tree.** A definition
  node cannot reference an instance node. This rule makes disposal safe and allows the nodes of
  one host to share an arena.
- **Disposal is enforced.** A host whose lifetime is one scope (a render, an occurrence, a CLI
  command) is declared with `using`. A host that outlives a scope is disposed by the object that
  created it: the server's shutdown, a React effect cleanup, or the `DisposableStack` of a
  command. As a fallback, a `FinalizationRegistry` frees the shared
  buffers of a host that was collected without disposal and counts the event (decision D8). A
  host registers when it first owns a value (`NodeHost.adopt`, `NodeHost.owning`). A host that
  never owned a value has nothing to release and is not counted.
- A **cache** is a keyed store of a host. Its declaration states the key, the bound and the
  event that disposes an entry.

### Leased entries

A mounted frame and a running workflow occurrence read an entry's instance nodes for longer than
one call. `NodeHostEntry` (`@noemata/std/node_host_entry.ts`) keeps such an entry alive while a
reader uses it:

- An entry wraps one disposable value and counts the leases open on it. Nodes hold no count and
  no list of readers.
- `lease()` returns a `NodeHostLease`: a `Disposable` whose `retired` reads whether the entry
  was retired. A reader holds it for as long as it reads the value: a
  `using` declaration, the cleanup of a React effect or of a block runtime hook, or the
  `DisposableStack` of a workflow run.
- `retire()` takes the entry out of service. The value is disposed at once when no lease is
  open, and otherwise when the last lease is released. A retired entry grants no lease
  (`NodeHostEntryRetiredError`), so the host removes it from its cache in the same step and
  builds a new entry for the next reader.
- A read of a kept value works while a lease is open, also after retirement. After disposal, a
  read that would build a kept value throws `NodeHostDisposedError`.
- Disposing the host disposes its entries whether or not leases are open. A lease released
  afterwards does nothing. A disposed entry drops its value, and a read of the value then
  throws `NodeHostDisposedError`. A lease that its holder keeps after the disposal therefore
  retains no node.
- A lease that is garbage collected without release is counted
  (`unreleasedNodeHostLeaseCount()`) and released. A fleet run must count zero.
- A count bound of a leased cache counts the entries in service. A retired entry that a reader
  still holds lives outside the bound until the reader releases it.

### Hosts

```
ProcessHost                      module constants built with q.cached; never disposed
└─ FrameStore                    documents, definition nodes, one interning table
   ├─ SourceDocument             its definition nodes; disposed when the file is replaced
   └─ ResolvedNodeHost           ViewNode per frame, WorkflowNode per workflow, in leased entries
      ├─ PageRenderHost          cache of 32 routes: PageInstanceNode, ViewInstanceNode
      │  └─ render               nodes built with q.uncached; disposed when the render ends
      ├─ WorkflowRuntimeHost     ViewInstanceNode per host frame, WorkflowInstanceNode per workflow
      │  └─ occurrence           nodes built with q.uncached; disposed when the run ends
      └─ ViewLookupHost          ViewInstanceNode per view that a lookup or a command reads
```

The tree states which host's nodes a host reads. `PROCESS_HOST` (`@noemata/std/process_host.ts`)
is the host of the empty view, and `SourceDocument` and the interning table are not built as
hosts.

- **`FrameStore`** keeps the documents with their definition nodes, and the resolved tier:
  `ViewNode`, `WorkflowNode` and the resolved resources and connectors files. It builds a
  `ViewInvocationNode` on request and keeps no instance node. The resolved tier stays in the
  store, because a store has one dialect and one settings file (decision D1).
  - The store holds one `ResolvedNodeHost` (`store/resolved_node_host.ts`) and does not extend
    `NodeHost`. A store and its `shared` member hold the same host, because the view nodes of
    the two read each other. `FrameStore.dispose()` is the one disposal path of the tier.
  - `ViewNode`, `ParameterizedViewNode`, `ResourceNode` and `WorkflowNode` are hosted nodes.
    `ViewNode.host` and `WorkflowNode.host` are fields. `ParameterizedViewNode.host` and
    `ResourceNode.host` read the host of their view node, and the empty view reads
    `PROCESS_HOST`.
  - **The node that builds a resolved node disposes it.** A view node disposes its
    parameterized views, the relations of those views and the resources of its relations. A
    parameterized view disposes its lowered view and the lowered view's relations. A
    parameterized relation disposes its bound relations. After disposal, `ViewNode.frame`,
    `closure`, `ancestors` and `ResourceNode.ref` stay readable, and a read that would build a
    kept value throws `NodeHostDisposedError`.
  - The caches `viewNodes` (key: the frame ID that `getViewNode` was asked for, which is the
    frame document ID or that ID with `/index`) and `workflowFiles` (key: workspace path)
    hold leased entries. An update retires the entry of each view node and workflows file that
    read a changed file, and `dispose()` disposes every entry in service whether or not a lease
    is open, and then the host. `getViewNode` after `dispose()` rejects with
    `NodeHostDisposedError`.
  - **A user holds a lease on the entry it was built from.** `leaseView(view)` and
    `leaseWorkflow(path, workflow)` return a `ResolvedNodeLease`, which has three outcomes:
    - A lease, for a node that an entry in service holds.
    - `'retired'`, for a node of the store whose entry an update retired or overtook. The
      caller builds nothing on the node and resolves again.
    - `'unheld'`, for a node that the store holds in no entry: a view node or a workflow node
      that code built, and a workflow node of a workflows file with a failed read.
  - A node host takes one lease when it builds an instance entry and releases it when the entry
    is disposed, so an instance entry without a store lease exists only for an `'unheld'` node.
    A render and an occurrence take none: they lease the instance entry, which holds the store
    lease.
  - A view entry holds leases on the entries of the view nodes that its view node reads: its
    imports and, in a store with local files, the published view of its frame. The import
    closure of a leased view node therefore stays undisposed.
  - A view resolution that an update overtook is not kept. `getViewNode` retires its entry and
    resolves again. A workflows file that an update overtook is returned to the load that
    started it without an entry: `leaseWorkflow` answers `'retired'` for its workflow nodes,
    and the store does not dispose them. A workflows file with a failed read is not kept
    either, because the next load may read it. The store's `UnkeptNodeHost` hosts its workflow
    nodes, `leaseWorkflow` answers `'unheld'` for them, and the store disposes that host and
    none of the nodes.
  - The cache `hostRoutes` (key: frame ID of the host frame) holds the resolved host route of
    each frame that hosts a workflows or resources file: the invocation, and the host route
    record with the hash of the view (`ViewInstanceRoute.viewHash`). An entry holds no instance
    node and no lease. `resolveHostRoute(path)` returns the kept result, so a key listing over
    the workflows files of one host frame resolves the host route once (`listObjectKeys`), and
    a second listing of an unchanged store resolves nothing. `holdsHostRoute(route)` reads
    whether a result is the one in service. A caller that builds an instance node from a
    result checks it. A key listing reads only the view hash and the view text, which stay
    readable after an update, and checks nothing.
  - The store resolves a view node again when an update disposed it in the microtask between
    its resolution and the read that parameterizes it (`bindRouteView`). Each further pass
    follows such an update.
  - The resolved connectors and resources files hold documents and entries and no hosted node.
    The store drops them at the update.
- **The node hosts are not adopted by the store's host.** A list of adopted hosts would grow
  each time the app replaces its `PageRenderHost`, so the store keeps none. Every creator
  disposes its node hosts before the store: the server at shutdown, the CLI commands with
  `using`, and the app's providers. The providers dispose through `useDisposalAfterUnmount`,
  which defers a node host by one microtask after the effect cleanups of a commit and the
  frame store by two. A node host that is disposed after its store releases leases on disposed
  entries, which does nothing.
- **`PageRenderHost`** (`store/page_render_host.ts`) is the `FrameResolver` of page renders. It
  holds the store, the engine and the command runner.
  - The route cache holds one leased entry per route path and params, with 32 entries in
    service. An entry holds the `PageRuntime`, its `PageInstanceNode` and its
    `ViewInstanceNode`. The host builds both instance nodes from the facts and the
    `ViewInvocationNode` that `FrameStore.resolveView` returns.
  - The host retires an entry when a resolve past the bound evicts it, when a store update
    changes the revision of its route, when its resolve fails, and when files changed while it
    resolved. It attaches to the store at its first resolve (`FrameStore.attachNodeHost`), so
    a stale entry is retired at the update. A host that resolved nothing is not attached and
    owns no value.
  - A resolve leases the view node of its route before it builds the instance nodes. When an
    update retired the view node before the lease (`'retired'`), the host resolves the route
    again. Each further pass follows such an update.
  - `resolve()` returns a `PageRuntimeLease`: the runtime and the lease on its entry. The lease
    opens before the runtime settles, and it reads the runtime from its entry. `runFrame` holds
    one with `using`.
  - `useResolvedFrame` holds the lease of the runtime that a mounted `@block/frame` renders and
    the lease of the runtime that one replaced (`MountedFrameLeases`). The reducer cycle that
    adopts a runtime releases no runtime that a cycle rendered: the frame's descendants receive
    the next runtime through the context in the same render pass, and a rendered element or a
    lookup in flight can read the replaced runtime after that pass. The replaced runtime is
    released at the adoption after the next one and at unmount.
    - While its host is alive, the lease of a replaced runtime retains the `PageRuntime` of
      the retired entry, its `PageInstanceNode` with the template registry, its
      `ViewInstanceNode`, and the store lease on the retired `ViewNode` with its import
      closure and published view. On an idle workspace it retains them until the next edit of
      the route.
    - After the disposal of its host, as when the app replaces its store, the lease retains
      the entry object and no node.
    - A reader of a replaced runtime that is still in flight at the second adoption after its
      runtime reads disposed instance nodes: a read that builds a kept value throws
      `NodeHostDisposedError`. The readers of a page runtime outside the engine cycle are not
      enumerated, so they hold no lease of their own, except the notebook completion.
  - A notebook completion holds the lease of its frame's runtime until the completion has
    settled (`leasedFrameMetadata`), because the view lookups compile against the view
    instance.
  - Three document caches hold pages resolved without a view, the template files of notebooks
    and the template files of lazy template uses. Their entries hold no instance node. The
    store update that changes an entry's route revision removes it.
  - The host owns one instance of the empty view, which it builds at the first read of
    `emptyView`. `standaloneRuntime(path)` builds a page instance of the standalone document
    over it, and the notebook editor discovers it for completions without a frame. `DBEngine`
    holds no view instance.
  - The app creates one host per session in `PageRenderHostProvider`, below the workspace
    context, and its three render surfaces read it with `usePageRenderHost()`. The provider
    creates the host during render, so its children render with a live host in the first commit
    and stay mounted when the store, the engine or the command runner is replaced. An effect
    cleanup disposes a host that left the tree. It defers the disposal by a microtask and skips
    it when the effect ran again, which React StrictMode does for a host that stays in the
    tree. A host that a discarded render created owns no value, so it needs no disposal and is
    not counted. `runFrame` and the store frame harness declare a host with `using`.
- **`WorkflowRuntimeHost`** holds the executor pool's engine, one `ViewInstanceNode` per
  host frame, one `WorkflowInstanceNode` per workflow, one instance of the empty view for the
  workflows files without a host frame, and one for the runs whose instance it does not keep
  (`leaseUnhosted`, `leaseBuilt`). Its caches have no count bound. A bound
  below the number of workflows would evict and rebuild instances on every scheduler tick. The
  size of the caches is the per-workflow cost times the number of workflows that the store
  lists. An entry is disposed when a store update removes or replaces its workflow or its host
  route. The server creates one runtime host beside its scheduler and executor pool and disposes
  it at shutdown, after the scheduler has drained. `noemata test`, the connector test and the
  detection scenario create a runtime host for the command. The host reads host routes through
  `WorkflowHostRoutes`, which `FrameStore` implements; a detection scenario and a benchmark that
  build a view without a store supply fixed routes.
  - A view entry holds the view instance and the store lease on its view node (`HostedView`).
    A workflow entry holds the workflow instance, a lease on its view entry and the store lease
    on its workflows file (`HostedWorkflow`).
  - The view cache is keyed by host frame ID, and by `null` for the workflows files without a
    host frame. A view entry records the host route it was built from. A build is not kept
    when the store retired its view node or no longer holds its host route, and the lease
    resolves the host route again; each further pass follows a store update.
    `HostRouteViewRetiredError` reports a host route in service whose view node was retired,
    which would repeat without an update.
  - A lease of an instance in service reads the workflow entry, compares its workflow node,
    counts the lease and returns without a promise. It runs no route code.
  - The lease of an instance that the host keeps reads the instance from its entry
    (`WorkflowInstanceLease.instance`). After the disposal of the host, the lease retains the
    entry object and no node, and a read of the instance throws `NodeHostDisposedError`.
  - `lease` and `leaseUnhosted` throw `WorkflowNodeRetiredError` for a workflow node whose
    store entry an update retired after the listing. The scheduler skips the workflow for the
    tick, as it skips an invalid file, and the next listing supplies the current node.
    `noemata test` and the connector test report the error as the failure of that workflow.
    The host takes the store lease of the listed node before it retires the entry that the
    node replaces, so a failed lease retires no instance in service.
  - The scheduler takes one lease per planned occurrence and releases the leases it took when
    a later lease of the same workflow fails. A tick derives every pending occurrence again,
    and the dispatcher replaces its pending candidates with the offer. An occurrence whose
    candidate of an earlier tick still waits for capacity is offered as a carried occurrence:
    the pending candidate keeps its lease when the lease is not retired and its instance was
    built from the listed workflow node. A run whose launch throws releases its instance lease
    and its coordinator lease.
  - `leaseBuilt(definition, files)` builds the `WorkflowNode` of a definition that code built,
    with the runtime host as its host, and leases its instance. The alert retirement uses it.
- **`ViewLookupHost`** (`store/view_lookup_host.ts`) is the node host of the view instances
  that a lookup or a command builds outside a page render and a workflow run.
  `discover(engine, resolve)` resolves a view, leases its view node, builds an instance
  without a host route and discovers it. The host adopts the instance and its store lease
  after the discovery succeeded and disposes both when it failed, so a failed lookup leaves
  nothing on the host. A view node that an update retired is resolved again, and
  `LookupViewRetiredError` reports a resolver that returns the same retired node.
  `discoverVariant` discovers a second instance of a view under the lease of the first. The
  view table check, the route param sample, and the guide tests declare one with `using`. A `FrameCatalog`
  holds a `CatalogLookupHost` in a leased entry: a lookup leases the entry while it reads, and
  the catalog retires the entry when the frame tree is replaced and at its own disposal. The
  workspace provider disposes the catalog in an effect cleanup.
- **Every instance node has a host.** `ViewInstanceNode` requires its node host, and tests pass
  `TEST_NODE_HOST`.
- **A hosted node is the host of what it keeps.** A `ViewInstanceNode` owns its engine facts.
  A `WorkflowInstanceNode` owns its detect step and its hashes. The detection instance node that
  the detect step keeps owns the instance statements of the detection and their kept compiles.
  A `PageInstanceNode` owns its template registry. A `ViewNode` owns its unscoped invocation, its parameterized views and the
  resources of its relations. A `ParameterizedViewNode` owns its lowered view, its level
  scalars and its table schemas, and a `ParameterizedViewRelationNode` its specs, its reach, its
  driver facts and its bound relations. A `ResourceNode` owns its column key and its driver
  facts. A `WorkflowNode` owns its secret sources. Disposing the node releases those values.
- **A render and an occurrence are the shortest-lived hosts.** The per-run `DisposableStack` of
  the executor pool and `QueryExecuteOptions.lifetime` already release the result blocks of a
  run. The run host extends that lifetime to the nodes the run builds.

### How an entry stays valid

The store reports a revision for each page route (`getRouteRevision`). A route's dependency
paths include its chain, scope, view import closure and hosted resources. Each route entry of a
`PageRenderHost` records the revision used to build it, and the host retires the entries whose
revision changed at the store update.

The store keeps the host route of each host frame in `hostRoutes`, a cache that is invalidated
by path. The paths of a host route are those of a route, the page file that serves the route
with its candidate paths, and the marker `?frame-files`, which an update that creates or removes
a frame file changes. Each change that retires the entry of the route's view node is among
them. A resolution that an update of one of its paths overtook is returned to the caller that
started it and is not kept, so a resolve that finishes late replaces no newer result. A store
and its `shared` member derive the markers of hosted resources files from different route
tries. A store therefore also drops the view entries and host routes that depend on a marker
that the update changed in its `shared` member.

`WorkflowRuntimeHost` is attached to the store, which calls it at each update that changed a
frame file (`StoreNodeHost.storeUpdated`). It retires a view entry at the update after
which the store no longer holds the host route the entry was built from
(`FrameStore.holdsHostRoute`). It retires a workflow entry when its view entry was retired or
when the store retired the entry of its workflow node; the entry reads both from the leases it
holds (`HostedWorkflow.stale`). The update that removes a workflow therefore retires its entry,
and retirement does not wait for a later read. An update that only moved a file between layers
drops no host route and retires no entry whose leases report on it. The host retires the entry
of a workflow node that the store holds in no entry (`'unheld'`) at every update, such a move
included, because no lease reports whether the update replaced the node. A view build in
flight stays through an update and checks its own result when it settles.

The store update retires the changed entries of the resolved tier before it calls its
attached node hosts, and it calls them before it marks and before it notifies its subscribers.
A node host that retires its instance entry in that call releases the store lease, and the
resolved node is disposed then, or when the last render or run that leases the instance entry
ends.

### Cost of the steady paths

- **A planned occurrence with an instance in service** costs one read of the workflow cache,
  one comparison of the workflow node, one count on the entry, two lease objects and one
  `FinalizationRegistry` registration, which the release removes. It runs no route code and
  creates no promise.
- **An occurrence that waits for capacity** costs two reads of the dispatcher's pending
  candidates and two comparisons per tick, and takes no lease. Each read searches the pending
  candidates of the workflow: the tick reads the lease to compare it, and the offer reads it
  again, because a pull can take the candidate between the two.
- **A store update** costs the runtime host one map read and one comparison per view entry and
  at most three field reads per workflow entry. The store intersects the changed paths with the
  paths of each kept host route.
- **A key listing** resolves the host route of each host frame once per store revision.

### `q.cached` and `q.uncached`

An interning table (`QueryInterningTable`, `packages/sql/src/shared/query_interning_table.ts`)
is one layer of interned query nodes and syntaxes: one node per node class and exact key, and one
syntax per position and text. The first half of step H5 built the tables and their builders.

**Layers.** A table has an optional parent table. The process table is the root. It holds the
module constants and is never released. A frame store owns a child of the process table
(`FrameStore.interning`); a store and its `shared` member use one table. A later step can give a
node host or an instance node a child of the store's table with `table.child()`.

**Lookup.** A lookup reads the requesting table and then each ancestor up to the process table.
It costs one `Map` lookup for the node class and one `Map` lookup per table of the chain until
the first hit. A host without a table adds no lookup. A table never reads a child or a sibling.

**Storage is a property of a builder.** A builder object reads the chain of one table
(`build.layer`) and stores a node that no table of the chain holds in one table
(`build.storage`), or in none. A table creates its builders once:

| Builders                 | Read the chain of        | Store a new node in            |
| ------------------------ | ------------------------ | ------------------------------ |
| `table.cached`           | `table`                  | `table`                        |
| `table.uncached`         | `table`                  | No table: the node is uncached |
| `q.cached`, `q.uncached` | The process table        | The process table, or no table |
| `build.layer.uncached`   | The chain of any `build` | No table                       |

**A node of a table holds only nodes of that table or of its ancestors.** Each interned node
records the level of its table: 1 for the process table, 2 for a store. A builder that stores in
a table builds a node uncached when its body holds an uncached node or a node of a higher level
(`holdsUncachedNode(body, level)`). The check compares levels and does not detect a node of
another chain with the same or a lower level; a builder is only passed nodes of its own chain.
The six node classes that override the check do not inspect alias and name leaves, as before.

**Who holds which builders.** No module state names a current table (decision D3).

| Call site                                   | Builders                                                                 |
| ------------------------------------------- | ------------------------------------------------------------------------ |
| A module constant                           | `q.cached`. The lint rule `cached-query-builder` allows it only there    |
| A document parse                            | `DocumentDefinitionNode.cached`, the store's cached builders             |
| The first lowering of a definition          | `QueryDefinitionNode.cached`, `WorkflowDefinitionNode.build`             |
| The lowering of a resolved node             | `ViewNode.cached`, `ViewRelationNode.cached` and the parameterized nodes |
| The reduction of a syntax's tree            | The cached builders of the table that stores the syntax                  |
| Compile code                                | `ViewSpec.build`, which `levelSpec` sets to the view's cached builders   |
| Compile code on the view without a frame    | `q.uncached`                                                             |
| The standalone document                     | `q.uncached`                                                             |
| A render or a workflow run                  | `q.uncached`, or `AuthoredLowerings.lookups` for a page query            |
| A detection instance that a run builds      | The builders of its workflow definition                                  |
| The body of a query template (`q.template`) | The uncached builders without `syntax`                                   |
| A dialect text method                       | The first argument: the builders of the text's owner, or `q.uncached`    |

**Builders bind templates.** `build.bind(template, values)` with cached builders returns the one
invocation of the template and values in the chain, stored in `build.storage`. The key holds the
template's `id`, a number unique in the process, in place of its body and slot owner, and the
keys of the values. The invocation is uncached when the template is derived, when its body
holds a node or a syntax of a table below the storage (`QueryTemplate.heldLevel`), or when a
value is uncached, of a table below the storage, or has no key. A render context value keys by
its fields, so the result can hold an equal context of an earlier bind. `q.uncached.bind` and
`template.bind` build a new invocation without a lookup, and rewrites and compiles build theirs
with `new QueryInvocationNode`. An interned invocation takes part in the mark like other
interned nodes and passes its template, prepared body and values.

**Builders build object nodes whose content follows from their body.** `build.object(NodeClass,
body)` builds an `InternedObjectNode` (`interned_object_node.ts`). The cached builders intern it
by the exact key of its body, which writes each query node in the body as a child reference, and
pass themselves to the constructor, so the nodes it derives from the body are stored in the same
table. A body with an uncached node, a node of a table below the storage, an object node or
another value without a key gets a new, uncached node. The uncached builders return the node of
the chain or a new node. A detection builds its `DetectionSourceNode`, `DetectionGroupByNode` and
`AlertGroupsNode` this way, so workflows with the same source or grouping share them.

**The process table holds module constants only.** No code path stores the content of a
document, a render or a run in it. The lint rule reports `q.cached` and `q['cached']` outside
the initializer of a module-level constant, a constant that names `q.cached` itself, and a
destructuring of `cached` from `q`. It does not follow `q` under another name or as an argument.

**A query that a document declares has a definition node.** A document parse builds a
`QueryDefinitionNode` for each query fragment whose input is an object or SQL text, and an
evaluation finds the node by the input object or by the text. The lowering of the definition
builds the statement syntax of SQL text once, with the document's builders, so a later lowering
parses nothing. A query input that no document declares, such as one that an expression
computes, lowers with `q.uncached` and parses its text on each lowering.

A workflows file builds the query definition nodes of its steps during parsing and interns no
query nodes then. A run finds them through `WorkflowNode.contextDocuments`, which starts with
the workflows file's own document. The first run interns nodes while lowering the workflow's
detection, emits, records and step queries, with the builders of the definition nodes.
`WorkflowNode.of` builds a definition that no document declares with `q.uncached`.

A detection instance that its step keeps across runs builds once, with the builders of its
workflow definition. A detection instance that a run builds from the settings it resolved
builds with the same builders, so the table of the definition stores its nodes. A run whose
settings equal the settings of an earlier run reads the stored nodes and adds none. A settings
value that differs per run adds one entry per distinct value until the next releasing update:
the evaluation statement of a burn-rate detection adds one entry per distinct objective. On one
burn-rate workflow whose objective is an expression with a repeating value, an occurrence costs
5.37 ms of CPU with these builders and 5.97 ms with the uncached builders of the same table
(mock engine, batches of 300 occurrences after warm-up, both variants interleaved in one
process).

**A caller of a dialect text method names the builders.** `parseOrThrow`, `parseOrRaw`,
`parseExpressionOrThrow` and `parseExpressionOrRaw` take the builders as their first, required
argument. Cached builders store the text's syntax and its reading in their table. `q.uncached`
keeps nothing: the text is parsed on each call unless the process table holds its syntax. Text
that a document of the store declares is parsed with the builders of its owner: the document's
definition node, the view relation, or the resource node's view relation. Text of no owner is
parsed with `q.uncached`: text read from the database, a statement typed in an editor, the
statement of a recorded execution with its values. The resource plan also parses a declared
expression with `q.uncached`, once per plan, because its functions take no builders. The rollup shape parses the `where` of a rollup with the cached builders of the
rollup's view table. A leaf whose syntax a table stores is read again with that table's cached
builders (`syntax.table?.cached ?? q.uncached`). The in-memory planner reads a leaf whose
syntax no table stores with `q.uncached`, which parses the leaf's text once per plan.

**Compile code stores in the store's table.** A compile combines nodes of the view: conjunctions
of predicates, `WITH` entries, macro expansions, and the leaves of measure and rollup column
names. These builds read `ViewSpec.build`, the view's cached builders, so a later compile of the
same level reads the nodes of the first. A node that holds a value of a run is uncached, because
the run builds its values with uncached builders. With `build.layer.uncached` in `levelSpec` a
compile would store nothing, and every one of the 84 cached lookups per steady workflow run would
build a node instead. A node host that owns a child table passes its builders at the same places:
`levelSpec` and `rollupReadBounds`.

- **No table stores a context filter.** A page or a run supplies the text of a context filter.
  `LevelFilters` (`level_filters.ts`) parses the text of each filter and the text of its skeleton
  with `q.uncached`, for a view of a store and for the view without a frame alike. A node that
  holds a filter's predicate is uncached, which includes the conjunctions of `levelSpec` and the
  compiled tree.
- **A statement parses a filter list once.** `ViewCompiler.planCompilation` creates one
  `LevelFilters` for the filters of a compile's options, and the first filtered level parses the
  list: one parse of the text of each filter, and one parse of the skeleton text of each filter
  that holds a value. A kept compile holds the `LevelFilters` and passes it to the plan of each
  replay, which parses no filter. A compile that the statement does not keep parses the list
  again.
- **A level shape lists the SQL text of each skeleton** (`LevelFilter.key`). Two shapes whose
  filters have the same skeleton texts are equal, also when two `LevelFilters` objects parsed
  them.

**A compile against the view without a frame stores nothing.** The view without a frame is a
module constant and has no store, and a compile against it builds from the content of a page or
a run. Its builders are `q.uncached` (`ParameterizedViewNode.cached`). Its context
filters are read as those of every compile: once per compile, and not at a replay of a kept
compile.

**`q.uncached` and node rewrites read the process table only.** `q.uncached`, `withBody`,
`mapChildren` and slot substitution build without a table in reach. They return a module
constant for an equal body and otherwise build a new node, also when the store's table holds an
equal node. At 200 workflows this turns 27 of 30 probe hits per steady workflow run into new
nodes and skips the key of 68 probe misses. The H5 results state the allocation.

A probe of a node class that no table of the chain holds a node of builds the node without a
key, because the lookup can only miss. `q.uncached.syntax.*` skips the lookup by text for a
position that no table of the chain holds a syntax of. Both read the size of the caches at each
call, so they stay right after a release emptied a cache.

A lookup reads the store's table before the process table. A module constant that is created
after a store interned an equal node is therefore a second node, and the store keeps returning
its own. No code compares a node with a module constant by identity, and the number of such
duplicates is bounded by the number of module constants.

**The table leaves with its store.** A parent table holds no reference to a child, and the
telemetry gauges hold each cache through a `WeakRef`. Three kinds of object reference a table:
the store (`FrameStore.interning`), a builder object (`build.layer`, `build.storage`), and each
`QuerySyntax` that the table stores (`QuerySyntax.table`). A query node holds its level and no
table. An object outside the store that keeps one builder or one stored syntax of a store
therefore keeps the whole table. The holders outside the store are the node hosts and the
renders and runs that lease their entries, and their creators dispose them before the store.
The process table holds no node and no syntax of a store, because the level check builds such a
node uncached. The fleet's `--assert-disposal` reads this from the heap snapshot: after the
disposal of the runtime host and the store, no path that avoids the `FrameStore` object reaches
the store's table, while the engine and the executor pool are still alive.

- **One interning table per store.** Documents and resolved nodes share SQL fragments and syntax
  nodes, so equal SQL text in two documents produces one node. The table has no count bound.
  Module constants stay in the process table, which the store's builders read after the store's
  table.
- **An interned node is released when no live owner reaches it.** An owner is an object that
  keeps query nodes for longer than a call: a document with its definition nodes, a resolved
  connectors, resources or workflows file, a view node, a host route, a route pattern scope, and
  the instance node of an entry of a node host. No owner keeps a list or a count of the nodes it
  acquired.
- **The store releases interned nodes with a mark at its update (decision D7).** At an update
  after an owner left, the store marks the interned nodes and syntaxes reached by live owners,
  then drops unmarked entries from its table. "The mark and the release" below describes it.
- **The syntax caches are released the same way.** A parsed syntax will hold a shared buffer
  (step H6), and dropping the syntax frees that buffer. Freeing these buffers is the main purpose
  of the release.
- The process-wide LRUs and their bound of 16,384 entries per class are removed (step H5, first
  half). `table.nodes()` and `table.syntaxes()` list the entries of one table, and
  `table.release(mark)` removes the entries that a mark did not reach.
- In the JavaScript heap, disposing a run host drops its references. In an arena, disposing a run
  host resets the region allocated for that run.

### The mark and the release

`FrameStore.update` releases the store's interning table when an owner left since the latest
release (`FrameStore.releaseInterned`). Such an update runs these steps in order: the store drops the
cache entries that read a changed file, each attached node host retires its stale entries
(`StoreNodeHost.storeUpdated`), the store marks, the table deletes the entries that the mark
did not reach, and the store notifies its subscribers.

- **An update marks only when an owner left.** The store compares the number of entries that
  its caches dropped (`FileDependentCache.drops`) before and after its invalidations, and each
  host reports whether an owner left it since the previous update
  (`StoreNodeHost.storeUpdated`). An update that changes no frame file returns before these
  steps. An update that drops no entry and finds no host that lost an owner does not mark.
- **No mark runs outside an update.** A host loses owners between updates: the route cache
  evicts a route, the last lease on a retired entry is released, a kept compile replaces another
  (`NodeHost.keptValueDropped`), or the host is disposed or collected. The host records it, and
  the entries wait for the next update that changes a frame file. An entry that no owner ever
  held sets no signal and is deleted by the next mark: a node that a compile stored and no kept
  compile holds, and the nodes of a detection instance that a run built from the settings it
  resolved. The mark reaches the kept instance of the workflow and not the instance of the run,
  so it deletes the entries of the run and none of the kept instance. A deployment whose frame files do not change runs no mark and
  releases neither.
- **The roots.** `FrameStore.markOwners` passes the documents of the seven document caches, the
  resolved connectors, resources and workflows files with their `WorkflowNode`s, the view
  nodes, the host routes and the built route pattern scopes. Each attached host passes the
  instance node of each of its entries (`StoreNodeHost.markEntries`): the entries in service,
  the retired entries with an open lease, and the instances of a `WorkflowRuntimeHost` that the
  host leased without keeping them. A `ViewLookupHost` passes an instance from its
  construction, before the discovery of its resources settles. A store with a `shared` member
  marks the owners of both, and the member itself neither marks nor releases
  (`FrameStore.markLiveOwners` and `releaseInterned` throw on it). The attached hosts are a set
  of weak references on the store (`FrameStore.attachNodeHost`). A host leaves it at its
  disposal, and the store removes the reference to a host that was collected without disposal,
  so that the count of undisposed hosts (D8) still reports it. A `WorkflowRuntimeHost` and a
  `ViewLookupHost` attach when they are constructed, and a `PageRenderHost` attaches at its
  first resolve.
- **The stamp.** A mark (`InternedMark`) takes the next value of a process-wide counter of 25
  bits, its epoch. A query node keeps the epoch of the latest mark that visited it in bits 5 to
  29 of its key flags, beside its level. `QuerySyntax`, `QueryTemplate` and
  `PreparedTableScalars` keep it in a number field. A mark returns at once from a node, a
  syntax or a template that carries its epoch, and from a node of a table above the marked
  table. It enters an uncached node and a node of a child table, which can hold nodes of the
  marked table. No pass clears the stamps. After 33 million marks the counter starts again at 1.
  A later mark of any table stamps the nodes it visits again, so `table.release(mark)` accepts
  only the latest mark of the process, made for that table (`StaleInternedMarkError`).
- **Each owner class states what it keeps.** `InternedHolder.markInterned(mark)` passes each
  kept value that holds a node to the mark, and it is declared next to the fields of the class.
  `QueryObjectNode` declares the method abstract, so a tier node class does not compile without
  it. A query node of the grammar passes its body, and a leaf class whose body holds a node
  passes it: the qualifier of a star item, the name of a window reference and the value of a
  parameter. `InternedMark.value` walks arrays, plain objects, maps and sets, and calls
  `markInterned` on a holder. It skips typed arrays, array buffers and instances of `Date`,
  `RegExp`, `Error` and `URL`, which hold no node.
- **A plain object type that a workflow instance keeps has a typed mark.** A module function
  `mark<TypeName>(value, mark)` beside the declaration of the type passes the fields that hold a
  node, a syntax, a template or a holder, and reads no other field. Its parameter has the type
  `MarkedFields<T, F>` (`interned_mark.ts`), where `F` gives every field of `T` as `'mark'` or
  `'skip'` in declaration order. A function whose `F` lacks a field of `T` does not compile, and
  one whose `F` names a field that `T` no longer has receives `never`. The function destructures
  the fields that `F` gives `'mark'`, so the unused-variable rule reports one that it does not
  pass. `MarkedFields` checks the names of the skipped fields and not their types. A skipped
  field whose type later gains a node is found only by the release tests over the packs.
  `MarkedVariants<T, F>` types the parameter of a mark of a union, which the function narrows
  by the field that names each member. It checks that `F` lists every field of every member,
  and not that the function passes them. The function ends with a branch that reads the last
  member, so a member added to the union does not compile until a branch takes it. The
  typed marks cover the stages, emits, parts, source arguments and kept compiles of the six
  detection kinds, the body of each detection node, and the value positions of a composed emit
  (`markComposedEmitProps`). A workflow definition node passes its parts through its detection
  node (`DetectionNode.markParts`), so its module imports no detection code.
- **`InternedMark.value` still walks a value whose type does not state what it holds:** the
  external tables of a kept run and the densify of a changes detection, which are expressions
  of any type, the arguments of a node query stage, whose type is the statement's own, the
  props of a stage type without a typed mark, the parameter values of SQL text in a composed
  emit, the held values of `DetectionEmitProps`, which only an emit site over columns from data
  keeps, the filter list of `LevelFilters`, and the body of each query node of the grammar.
- **The mark cannot enter a function, a promise, a weak collection or an instance of a class
  without `markInterned`.** A kept function therefore keeps the nodes it reads in fields that a
  `markInterned` passes (`DetectionEmitProps`), and a typed `markInterned` skips a function that
  captures no node (the staging selectors of a detection instance, the statement of a
  `StructuredNodeQueryNode`). A typed mark passes any other field of a function type to
  `InternedMark.value`, so the recording mark counts a function in it: the coverage gate of an
  alert stage and a level option of a run. The mark of a release ignores a value it cannot enter.
  `RecordingInternedMark` (`@noemata/sql/testing/`) counts each by class name, with `Function`
  for a function, and the tests of the release and the release steps of the fleet benchmark fail
  when it counted one.
- **A released node stays usable.** It keeps its level, and a later build of an equal body or
  text stores a new entry.
- **The result of a computation in flight, a plan and a stale value are no roots.** A view
  build of a host, a route resolve and the load of a workflows file store their result in an
  owner when they settle. A mark that runs before that does not reach the result. The compiled
  tree of a plan holds entries that compile code stored, and no owner holds the plan of a
  mounted page or of a running occurrence. A caller can hold a resolved value across the update
  that replaced it. An entry that only such a value holds is deleted. Today the only effect is
  that a later build of an equal body stores a second node, so two equal nodes exist until the
  first is collected. Step H6 lists these holders, because a table that owns buffers must not
  free an entry that one of them reads.
- **The disposal of a store drops its table as a whole**, as before.

`releasedEntriesHeld` (`@noemata/sql/testing/released_entries.ts`) checks that a mark is
complete. It takes a weak reference to each entry of a table, runs a release, forces a
collection, and returns the released entries that an object still holds. The unit tests of the
mark and of the store release use it, and so does each release step of the fleet benchmark
(`--release-after`, `--churn`). `pack_interned_release.test.ts` runs it over a store of every
pack, with every pack workflow leased and its detect step built, five pack pages resolved, and
an update that drops one frame document. The same test checks each node class with
`unmarkedBodyNodes`: a walk of the body of each interned node that the mark visited finds only
nodes that the mark visited or nodes of a table above.

## 4. Decisions

Decided on 2026-11-27.

- **D1. The resolved tier stays in the frame store.** A store has one dialect
  (`FrameStoreOptions.dialect`) and one settings file, and a process never serves two dialects
  from one store. Both node hosts of a process share one `ViewNode` per frame.
- **D2. Interned nodes are shared per store and released with their owners.** Section 3
  describes the table and the release.
- **D3. A `q.cached` call site receives its owner's builder as a parameter.** About 520 call
  sites build with `q.cached`, including 385 in detection lowering. No module state names a
  current owner.
- **D4. Resolved and instance nodes hold their host.** A read of a disposed node can then throw.
  Query nodes hold no host. The fleet benchmark measures the field.
- **D5. "Host frame" and "node host" stay two terms.** "Host frame", "host route" and
  `_host_frame_id` name the frame above a file. `PageRenderHost` and `WorkflowRuntimeHost` name a
  process part, as the evaluation contexts design (#2287) does. Documentation writes both terms
  in full.
- **D6. `PageRenderHost` starts with a bound of 32 routes.** One host per app session replaces
  three resolvers with 32 routes each. A heap snapshot states the retained bytes per route
  before the bound changes.
- **D7. The store marks its live interned nodes at an update and drops the others.** Decided on
  2026-11-27 after step H0. The mark adds no bytes per workflow and no count, and it covers the
  node caches and the syntax caches. A mark at 6,000 workflows follows 2.02 million references to
  query nodes and takes 73 ms on the main thread; the estimate before step H5 was 1.8 million
  references. The H5 results state why the mark exceeds 20 ms and what would bound it. The alternatives were an owner list with a count per node, which
  costs 2.4 to 6.9 KB per workflow, and holder counts with a walk of the owner at disposal,
  which never release a node that no owner stores.
- **D8. Disposal is enforced with `using`, and a `FinalizationRegistry` is the fallback.** Decided
  on 2026-11-27. A host that outlives a scope is disposed by the object that created it, before
  the hosts whose nodes it reads. No host adopts another host, and no `DisposableStack` of a
  parent holds one. Section 3 states the rule. A fleet run must count zero fallback events.
- **D9. A reader leases a cache entry.** Decided on 2026-11-27 during step H2. A host retires an
  entry at eviction or at the store update that invalidates it, and the entry's value is
  disposed when its last lease is released. "Leased entries" in section 3 describes the
  mechanism.
- **D10. Definition and resolved tiers store in the store's table, and run code stores in no
  table.** Confirmed on 2026-11-27. An interned node is shared by many workflows, so a table per
  definition node would end the sharing. A host without a table adds no lookup. The exception
  is the detection instance that a run builds from its settings, which uses the builders of its
  definition; section 3 gives the measurement.

## 5. Steps

Each step is one PR or a short stack. Steps H1, H2 and H5 do not depend on each other.

- **H0. Measurements.** Add one row per planned host to the fleet benchmark's `OWNER_GROUPS`.
  Use `nodeAccounting` to count interned nodes per workflow and owners per node. These counts give
  the bytes used by owner counts and owner lists. Also count how often a compile replaces another
  view instance's kept compiles.
- **H1. `WorkflowRuntimeHost` (built).** The host owns the view instances per host frame, the
  workflow instances and the instance of the empty view. The store keeps no instance node: it
  returns the invocation and the host route of a host frame (`FrameStore.resolveHostRoute`) and
  validates the workflows file. The scheduler, the executor pool, `noemata test`, the connector
  test and the alert retirement read instances from the host. A `WorkflowNode` that pins no
  connector and declares no secret source reads one shared empty map for `connectors` and one
  for `secrets`.
- **H2. `PageRenderHost` (built).** The host holds the engine, the route cache, the document
  caches and the instance of the empty view of page renders. `FrameStore.resolveView` builds no
  instance node, and `DBEngine` holds no view instance.
- **H3. Prepared forms on instance statements (built).**
  - An `InstanceStatement` (`db/instance_statement.ts`) holds a statement's query and its
    prepared form (`PreparedStatement`), a cache of one entry: its key is what the compile read
    (`CompileReads`), and the interning table of the compile lists it and drops its fragments on
    a release whose mark does not reach it.
  - A detection instance node that its `DetectionStepNode` keeps (`DetectionInstanceBody.kept`)
    builds an instance statement for the evaluation of a threshold or extract detection
    (`detectionSourceStatementRun`), each alert transition statement
    (`AlertTransitionStatements`), each alert projection (`AlertMachine`) and each emit
    projection (`SourcedEmit.arguments`). A `WorkflowInstanceNode` drops its detect step when it
    is disposed, which releases the step's instance statements; the next release of the store's
    table drops the fragments of their prepared forms.
  - A run passes the instance statement in place of its query: a node query's statement
    function returns it, the lowering carries it (`LoweredQuery.instanceStatement`), and
    `InstanceStatement.plan` plans it with its prepared form, or compiles it through
    `DBEngine.compileStatement` (`StatementInput`, `ViewCompiler.compileInstance`).
  - The compiler keeps no compile for a query node. A run passes a query node for a statement
    that it built: a statement that a node query binds on each call, the statements of a
    detection instance node that a run builds from the settings it resolved, the statements of
    a retirement run's machine, and every authored query expression.
  - A page keeps no compile. A mounted page query lowers its expression again on every
    evaluation, such as a window change or a refresh (`QueryPipeline.plan`), and each lowering
    binds its template again, so no invocation outlives the evaluation that built it. The
    lowered nodes that a query definition keeps are select nodes and statement leaves, and the
    compiler keeps a compile only for an invocation. The lease of a mounted frame keeps the
    route's `ViewInstanceNode` across evaluations and keeps no statement.
  - A page statement could replay when the `QueryPipeline` of the mounted query held one
    `InstanceStatement` for the query it runs and passed it at every evaluation. The values that
    change between evaluations, which are the contexts of nested levels and the clause nodes of
    `@expr/*` values, would then have to reach the compile as values of the plan, as the context
    of the root level does, in place of slot bindings of a new invocation.
- **H4. The store disposes the resolved tier (built).** The store holds a `ResolvedNodeHost`
  and keeps each `ViewNode` and each workflows file in a leased entry. An update retires the
  entries that read a changed file, and a retired view node is disposed with its parameterized
  views, its bound relations and its resources when the last lease is released. Instance
  entries hold the leases. `ViewInstanceNode` requires a node host, and `ViewLookupHost` hosts
  the instances of lookups and commands.
  - The resolved connectors and resources files hold no hosted node. The store drops them at
    the update and disposes nothing.
  - A workflows file that an update overtook during its load, and one whose read failed, gets no
    store entry. Its reader receives the file. `leaseWorkflow` answers `'retired'` for the
    workflow nodes of the overtaken file and `'unheld'` for those of the file with a failed
    read, and the store disposes neither.
- **H5. `q.cached` under an owner.** The first half is built: the store has its interning table,
  call sites receive the owner's builders, and the dialect text methods require them (section
  3). Compile code stores in the store's table instead of becoming lookups; section 3 states why
  and where a host layer replaces it. The second half is built: the store update that disposed
  an owner marks the live interned nodes and syntaxes and drops the unmarked entries (D2, D3,
  and D7; section 3, "The mark and the release").
- **H6. Arena-backed hosts.** The ClickHouse AST of a kept compile is encoded into the shared
  arena of its host, and the SQL workers render and execute from it. The syntax caches become
  shared buffers that the mark of step H5 frees. [`node-asts.md`](node-asts.md) is the design of
  this step: every node returns the AST of its dialect as a fragment in a buffer, and the
  in-memory engine plans from fragments. The holder check (`holdsUncachedNode`) does not detect a node of a sibling table, and
  the six overrides that skip alias and name leaves need a check once a table owns buffers.
  - **Before a table owns buffers, a release must not delete an entry that a plan or a
    computation in flight reads.** The mark of step H5 reaches the owners only (section 3, "The
    mark and the release"). These holders read entries that no owner holds at the time of a
    mark:
    - The plan of a mounted page and the plan of a running occurrence, whose compiled tree
      (`CompiledPlan`) holds entries that compile code stored through `ViewSpec.build`.
    - A `FileDependentCache.load` derivation that settles into its cache after the mark because
      none of its paths changed: the seven document kinds, the connectors, resources and
      workflows files, the view nodes and the host routes. The cached value then owns the
      deleted entries for the life of its cache entry.
    - The build of a route pattern scope while `RoutePatternEntry.built` is `null`.
    - `PageRenderHost.#loadRoute` until it sets the page instance of its entry.
    - A view build of `WorkflowRuntimeHost.#viewEntry`.
    - The subscribers of `frameTree$` (`FrameCatalog` and two app hooks), which run inside
      `FrameStore.update` before the hosts retire their entries and before the mark. The listing
      that a subscriber starts is in flight at every mark. Store listeners run after the
      release.
    - A caller that holds a `WorkflowListing` or a `RouteView` across an update, and a mounted
      `@block/frame` that holds a `PageResolution` of a document cache of `PageRenderHost` after
      the host removed the stale entry.

### H0 results (2026-11-27)

Fleet benchmark with 200 to 6,000 workflows on 8 host frames, three occurrences, plans on the
main thread. `packages/clickhouse/src/server/benchmarks/fleet/README.md` describes the commands.

- **A workflow retains 28.6 KB.** The instances that `WorkflowRuntimeHost` will own hold
  12.4 KB, documents and definition nodes 6.5 KB, kept compiles 4.5 KB, interned nodes 1.2 KB,
  the resolved tier 0.9 KB and everything else 3.3 KB.
- **The interning caches hold 18,423 nodes at 6,000 workflows**, and a workflow adds 1.4 to 3.3
  nodes. The largest cache holds 4,335 of its 16,384 entries, and no cache evicts. At 3,000
  workflows 1.0 of 7.6 MiB of interned nodes is held by the caches alone.
- **A workflow acquires 867 interned nodes once**, in its first run: 580 distinct nodes, 304 of
  them roots. Every later run acquires 92 more through cached builders in compile code, and all
  of those lookups are hits.
- **No compile replaced the kept compiles of another view instance** in the fleet, in five page
  cases, or in three renders of each page in one process. 36% of the compiles of a steady
  occurrence replay a kept compile.
- **Each steady run keeps 1.75 compiles per workflow on statement nodes that the run built.** The
  next run builds those nodes again and reads none of the kept compiles. Every kept compile of a
  page render is of this kind.
- Not measured: two routes of one pattern, a mounted page query that compiles again, a fleet in
  which workflows are removed, and workflows that use a template.

### H1 results (2026-11-27)

Fleet benchmark with 200 workflows on 8 host frames, three occurrences, plans on the main thread
(`--sql-workers=0 --assert-disposal`).

- **The outcomes match the recording.**
- **The rows of `WorkflowRuntimeHost` hold 13.8 KB of heap per workflow at 200 workflows.**
  Detection steps and their instances hold 10.6 KB, alert machines 2.2 KB, the rest of the
  workflow instances 0.6 KB, the view instances 0.1 KB, and the host with its cache entries
  0.4 KB (2.0 objects per workflow). The resolved tier holds 30.2 KB per workflow at this count,
  5.8 MiB in total: the resolved views and resources of the 8 host frames hold 5.7 MiB, and the
  workflow nodes 0.1 MiB (0.5 KB per workflow).
- **The disposal assertion passes.** After the disposal of the runtime host, the heap snapshot
  holds no `ViewInstanceNode` and no `WorkflowInstanceNode` whose `host` is a runtime host, and
  no node host was collected without disposal. The engine keeps its own instance of the empty
  view until step H2.
- Not measured: RSS slope per workflow and soak CPU per occurrence, which need runs at larger
  counts.

### H3 results (2026-11-27)

Fleet benchmark with 200 workflows on 8 host frames, three occurrences, plans on the main thread
(`--sql-workers=0`), with `--owner-counts` and once with `--assert-disposal`.

- **The outcomes and requests match the recording.**
- **A steady occurrence replays the same 450 compiles (2.25 per workflow) and keeps none.**
  Before the step it kept 370 compiles per occurrence on statement nodes that the occurrence
  built. The first occurrence keeps 450 compiles and kept 838 before.

  | occurrence | invocation compiles | of instance statements | replayed | compiled | kept before | kept |
  | ---------: | ------------------: | ---------------------: | -------: | -------: | ----------: | ---: |
  |          1 |                1284 |                    564 |        0 |     1284 |         838 |  450 |
  |       2, 3 |                1224 |                    564 |      450 |      774 |         370 |    0 |

- **The replayed statements are the alert transition statement and the emit projections of a
  detection.** 142 replays per occurrence are transition statements and 308 are emit
  projections.
- **114 compiles per occurrence (0.57 per workflow) are of an instance statement and are neither
  replayed nor kept.** Each is an emit projection or a transition statement that reads only
  inline tables. One of its levels references a name that a view table declares as a scalar, or
  selects `*`. The compile then reads the spec of that view table, or of every view table
  (`reachLevel` in `compile_query.ts`).
- **Retained heap per workflow rises by 0.1 to 0.4 KB at this count.** Two snapshots reach 579.7
  and 580.0 KB per workflow, and one snapshot reached 579.6 KB before. A workflow holds 3.6
  instance statements, each an object of two fields, and 2.25 kept compiles. The rows of
  `WorkflowRuntimeHost` hold 18.5 KB per workflow: the 13.9 KB of step H1 and the 4.6 KB of the
  kept compiles.
- **A steady run allocates 2.7 KB less per workflow** (5,200.7 KB against 5,203.4 KB, one run
  each).
- **The disposal assertion passes.** After the disposal of the runtime host, the heap snapshot
  holds no `ViewInstanceNode`, no `WorkflowInstanceNode`, no `InstanceStatement` and no
  `KeptStatementCompile`.
- The heap and allocation numbers were measured on step H1 without step H2. On steps H1 and H2
  the counts of the table are the same, and one snapshot reaches 579.4 KB per workflow.
- Not measured: RSS slope per workflow and soak CPU per occurrence, a workflow whose detection
  settings a run resolves, and a page query whose inline tables emit again.

### H4 results (2026-11-27)

Fleet benchmark with 200 workflows on 8 host frames, three occurrences, plans on the main thread
(`--sql-workers=0 --assert-disposal`), one run on steps H1 to H4.

- **The outcomes match the recording.**
- **The rows of `WorkflowRuntimeHost` hold 18.5 KB of heap per workflow**, as in step H3. The
  resolved tier holds 30.4 KB per workflow: the resolved views and resources 29.8 KB, and the
  workflow nodes 0.6 KB. Step H1 measured 30.2 KB. A workflow reaches 580.3 KB in the snapshot.
- **A view instance entry opens one lease on the store entry of its view node.** A workflow
  instance entry opens one lease on the view entry of its host frame and one on the store entry
  of its workflows file. A steady occurrence opens one lease on the workflow entry of the
  runtime host and none on the store. The fleet's workflow nodes are built by the benchmark, so
  its workflow instance entries open no store lease.
- **The disposal assertion passes.** After the disposal of the runtime host and of the store,
  the heap snapshot holds no `ViewInstanceNode`, `WorkflowInstanceNode`, `InstanceStatement`,
  `KeptStatementCompile`, `ViewNode` or `WorkflowNode`, and the two `ParameterizedViewNode`s of
  the empty view. No node host was collected without disposal, and no lease was collected
  without release.
- Not measured: RSS slope per workflow and soak CPU per occurrence. A steady occurrence took
  5.60 ms of CPU per workflow in the one run, and no run of the previous step was made to
  compare it with.

### H5 results, first half (2026-11-27)

Fleet benchmark with 200 workflows on 8 host frames, three occurrences, plans on the main thread
(`--sql-workers=0`), once with `--assert-disposal` and once with `--owner-counts`, on steps H1
to H4 and on this step.

- **The outcomes and requests match the recording.**
- **The cached lookups of a run are the same.** A workflow acquires 972.5 interned nodes in its
  first run and 84.2 in every later run, and keeps 888.3. A steady run makes 37.6 exact-key
  hits, 45.2 text hits and 1.4 syntax hits per workflow, and no miss. The statement compiles are
  those of step H3: 1,224 per steady occurrence, 450 of them replayed.
- **`q.uncached` returns 2.9 interned nodes per steady workflow run, against 29.8.** The probes
  of a run read the process table only: 10.8 miss and 309.1 skip the lookup, against 78.9 and
  209.2.
- **Reachable heap is 578.6 KB per workflow against 577.8 KB**, two snapshots against one.
- **A steady occurrence allocates 18 to 22 KB more per workflow with plans on the main thread**:
  5,848 and 5,852 KB in two runs against 5,830 KB in one. The cause is not identified. A
  sampled allocation profile of the last occurrence reports no larger total for this step and
  attributes the differences to functions that V8 inlines differently. With two SQL workers,
  before the rebase onto steps H1 to H4, one run each allocated 4,892 KB against 4,890 KB.
- **Steady CPU is 5.25 and 5.36 ms per workflow against 6.14 ms**; step H4 measured 5.60 ms.
- **The disposal assertion passes**, with the check of the store's interning table. The snapshot
  holds three tables: the process table, the table of the scenario fixtures, and the table of
  the disposed store, which only the store reaches.
- Not measured: RSS slope per workflow, soak CPU per occurrence, a page render, and the
  disposal of a store in the app.

### H5 results, second half (2026-11-27)

Fleet benchmark on 8 host frames with 32 workflows files, three occurrences, plans on the main
thread (`--sql-workers=0`), one run per count, on the fix of the host leases (`222de0f675`).

A mark after the last occurrence (`--mark`), which deletes nothing. The median is over 15 marks.
The CPU time of the main thread equals the elapsed time in each row.

| workflows | first mark ms | median mark ms | holders entered | references followed | table entries | reached | not reached |
| --------: | ------------: | -------------: | --------------: | ------------------: | ------------: | ------: | ----------: |
|       200 |          19.5 |            7.7 |           8,126 |             321,156 |         6,680 |   6,586 |          94 |
|     1,000 |          37.3 |           22.7 |          22,996 |             578,027 |         9,300 |   9,204 |          96 |
|     3,000 |          73.8 |           60.3 |          59,843 |           1,186,965 |        13,258 |  13,162 |          96 |
|     6,000 |         166.9 |          113.4 |         115,210 |           2,113,066 |        17,432 |  17,336 |          96 |

A mark after the review fixes follows the same number of references and enters the same number
of holders at each count. A repeat on a machine that other runs loaded (steady CPU of 6.0 to
6.8 ms per workflow, against 5.1 for the table) took a median of 9.8, 23.7, 65.6 and 123.8 ms.

The table was measured with a walk of the plain values that a workflow instance keeps. With the
typed marks of those values, one run at 6,000 workflows (steady CPU of 5.76 ms per workflow):

| workflows | first mark ms | median mark ms | holders entered | references followed | table entries | reached | not reached |
| --------: | ------------: | -------------: | --------------: | ------------------: | ------------: | ------: | ----------: |
|     6,000 |          93.3 |           73.2 |         124,805 |           2,020,129 |        17,432 |  17,336 |          96 |

A churn run at 200 workflows with the typed marks released 94, 222 and 27 entries in the three
steps that mark, as in the table below, and no object held a released entry. Both runs passed
the evaluation run of a threshold, seen and value change instance and the flags of an alert
levels node to the mark twice, which the marks no longer do.

The store updates of a churn run (`--release-after=2 --churn=0.25`). "Step ms" is the whole
update. "Held" counts the released entries that an object still held after a forced collection.

| workflows | step                                    | step ms | marked | mark and delete ms | entries before | released | held |
| --------: | --------------------------------------- | ------: | :----: | -----------------: | -------------: | -------: | ---: |
|       200 | release after occurrence 2              |    11.2 |  yes   |               11.2 |          6,680 |       94 |    0 |
|       200 | update: add a workflows file            |     2.5 |   no   |                    |          6,586 |        0 |    0 |
|       200 | update: remove 8 files, 48 workflows    |    12.2 |  yes   |               10.0 |          6,586 |      222 |    0 |
|       200 | update: replace one host frame file     |    10.9 |  yes   |                9.1 |          6,364 |       27 |    0 |
|     1,000 | release after occurrence 2              |    27.9 |  yes   |               27.9 |          9,300 |       96 |    0 |
|     1,000 | update: add a workflows file            |     3.2 |   no   |                    |          9,204 |        0 |    0 |
|     1,000 | update: remove 8 files, 248 workflows   |    28.0 |  yes   |               25.2 |          9,204 |      649 |    0 |
|     1,000 | update: replace one host frame file     |    24.5 |  yes   |               22.5 |          8,555 |       29 |    0 |
|     3,000 | release after occurrence 2              |    60.4 |  yes   |               60.4 |         13,258 |       96 |    0 |
|     3,000 | update: add a workflows file            |     3.6 |   no   |                    |         13,162 |        0 |    0 |
|     3,000 | update: remove 8 files, 744 workflows   |    55.4 |  yes   |               52.1 |         13,162 |    1,269 |    0 |
|     3,000 | update: replace one host frame file     |    57.0 |  yes   |               54.3 |         11,893 |       47 |    0 |
|     6,000 | release after occurrence 2              |   120.3 |  yes   |              120.3 |         17,432 |       96 |    0 |
|     6,000 | update: add a workflows file            |     5.3 |   no   |                    |         17,336 |        0 |    0 |
|     6,000 | update: remove 8 files, 1,496 workflows |   125.0 |  yes   |              118.6 |         17,336 |    1,981 |    0 |
|     6,000 | update: replace one host frame file     |    95.1 |  yes   |               91.0 |         15,355 |       78 |    0 |

"Mark and delete ms" was read from a timer in the store, which the store no longer has; the
report now prints the step time alone. A repeat of the churn run after the review fixes released
the same number of entries in every step, and no object held a released entry.

- **A mark at 6,000 workflows takes 73 ms, and the bound of 20 ms is not met.** The mark costs
  about 4 ms for the 8 host frames and 12 µs per workflow. It follows 2,020,129 references to
  query nodes and enters 124,805 holders. The run of the first table, on an earlier commit with
  the walk, followed 2,113,066 references and entered 115,210 holders. Over the pack store,
  where one commit gives both counts, the typed marks follow 211,400 references against 214,981
  and enter 15,031 holders against 15,339. The first version of the mark took 159 ms. Typed
  `markInterned` methods for the classified scalars, the table specs, the invocation arguments
  and the choices of a kept compile brought it to 113 ms, and a kept detection instance no
  longer passes the parts that its definition passes. Typed marks for the plain values that a
  workflow instance keeps brought it to 73 ms.
- **The typed marks replace the walk of the plain values of a workflow instance.** Before the
  typed marks, a count of the objects that the walk entered per workflow attributed 33% to the stages
  of the detection instance, 23% to its emits, 14% to the parts of the definition, 11% to the
  same parts read through the instance, 10% to the choices of the kept compiles, 8% to the
  evaluation statement and 6% to the body of the detection node. Over the workflows of every
  pack, the typed marks reduce the plain objects and arrays that a mark of the store enters
  from 121,189 to 62,141 and reach the same entries. The objects that it still enters are the
  bodies of query nodes of the grammar, which each mark enters once, and the view side of the
  store.
- **The remaining time was not attributed.** The typed marks follow about as many references
  as the walk did. A profile of a mark of the pack store, whose heap is small, gives 9 ns per
  reference, which is 18 ms of the 73 ms at 6,000 workflows. Each mark also reads the objects
  that every workflow keeps for itself: its instance nodes, its instance statements and the
  inputs, choices and level shapes of their kept compiles.
- **What would bound the mark.** A bound that does not grow with the fleet needs a mark that
  visits a budget of instance entries per update and releases an entry once every owner was
  visited after the entry was last reached, or a mark that runs in slices after the update.
  Neither is built: the 73 ms at 6,000 workflows are accepted for this stack.
- **An update that disposes no owner does not mark.** Adding a workflows file costs 2.5 to 5.3
  ms. An update that marks costs the mark and 2 to 6 ms.
- **No step of the fleet released an entry that an object held.** No object held a released
  entry after a forced collection, and no mark met a value that it could not enter. The fleet
  definitions build a part of the owner classes: they hold no extract detection, whose emit
  props keep nodes of their own.
  `pack_interned_release.test.ts` checks the same over every pack workflow and five pack pages,
  and `frame_store_interned_release.test.ts` for a `WorkflowRuntimeHost` and a `PageRenderHost`
  on one store, for a retired instance that a run still leases, and for a lookup instance whose
  discovery is pending.
- **The occurrence after a release stores 86 to 88 entries in total, not per workflow.** After
  three occurrences 94 to 96 entries have no owner at any fleet size: nodes that compile code
  builds with the store's cached builders and no compile keeps. A release deletes them, and the
  next compiles store them again. An occurrence without a release before it stores no entry.
  The outcomes and requests of the occurrence after the release match the recording.
- **A removed workflow releases 1.3 to 4.6 entries.** The other nodes of its statements are
  shared with the workflows that stay.
- **No work is added per occurrence.** Steady CPU is 5.10 and 5.17 ms per workflow at 6,000 and
  3,000 workflows. Heap in use after the last occurrence is 112.7 MiB at 200 workflows and
  grows by 25.6 to 29.1 KB per workflow up to 3,000 workflows. The stamp adds one number field
  to each syntax, template and prepared table scalars, and no field to a query node. The heap
  was not compared with a run of the previous step.
- **Kept values that this step adds.** `FrameStore.nodeHosts` holds a weak reference to each
  attached host. `WorkflowRuntimeHost` and `PageRenderHost` each keep the retired entries with
  an open lease, and remove an entry when its last lease is released. `WorkflowRuntimeHost`
  keeps the unkept instances whose lease is open. `ViewLookupHost` keeps the instances it built
  until its disposal. A route pattern entry of the store keeps its built scope beside the
  promise of the scope. The table of section 2 states the key, the bound and the release of
  each.
- **The disposal assertion passes** at 200 workflows, and the outcomes match the recording.
- Not measured: a mark in the app with mounted pages, RSS slope per workflow, soak CPU per
  occurrence, and an update that lands while a view build, a workflows file load or a plan of a
  mounted page is in flight.

### Results of steps H1 to H5 against their base (2026-11-27)

The base is `main` with the owner counts of step H0. Plans run on the main thread
(`--sql-workers=0`), and base and tip runs alternate. Other work ran on the machine during the
measurements, so each row gives the spread.

| Measure                                             |      Base |       Tip | Spread          |
| --------------------------------------------------- | --------: | --------: | --------------- |
| Soak, main-thread CPU per occurrence (4 rounds)     |  6.233 ms |  6.191 ms | 0.15 ms         |
| Soak, heap in use after disposal (9 runs)           |  82.1 MiB |  80.7 MiB | 1.6 and 1.2 MiB |
| Fleet, heap in use at 3,000 workflows               | 186.3 MiB | 187.7 MiB | 0.1 MiB         |
| Fleet, heap in use at 6,000 workflows               | 266.4 MiB | 267.7 MiB | 0.7 MiB         |
| Fleet, heap per added workflow, 3,000 to 6,000      |  27.30 KB |  27.35 KB | 0.28 KB         |
| Fleet, steady main-thread CPU per workflow at 6,000 |   5.71 ms |   5.52 ms | 0.5 ms          |
| Fleet, compiles that a steady occurrence keeps      |    10,496 |         0 |                 |
| Fleet, table entries at 6,000 workflows             |    18,423 |    17,860 |                 |

- Soak CPU per occurrence is no higher. The fleet's CPU, allocation and end RSS differ by less
  than their spread. Heap in use is 1.3 MiB higher at both fleet sizes, and the heap per added
  workflow is equal within the spread.
- The 17 cases of the compiler workload differ by less than their spread over 10 rounds: the
  five page cases have ratios of 0.981 to 1.038.
- End RSS of the fleet at 6,000 workflows varies by 314 to 564 MiB between runs of one build.
  With `--no-allocation-site-pretenuring` the tip ends 28 MiB above the base, and with
  `--heap-growing-percent=100` it ends 21 MiB above, from one run per side.
- A mark at 6,000 workflows took 108.5 ms at the median of 15 and followed 2.14 million
  references with a walk of the plain values of a workflow instance. With the typed marks of
  those values it takes 73.2 ms and follows 2.02 million references. The churn run at 6,000
  workflows holds no released entry after any step.
- The disposal assertion passes at 3,000 workflows.

## 6. Acceptance

- Each step reports retained heap per workflow, the fleet benchmark's RSS slope per workflow and
  soak CPU per occurrence, and page numbers after those. A small increase in retained heap per
  workflow is accepted when the step states it; a later step can reduce it. Soak CPU per
  occurrence must be no higher.
- A fleet run counts zero hosts that the `FinalizationRegistry` fallback released.
- Treat an RSS difference between builds with equal retained heap as evidence only when the V8
  control runs in [`performance-findings.md`](performance-findings.md) confirm it.
- A fleet assertion disposes the runtime host and the store after the last occurrence and reads
  a heap snapshot: no `ViewInstanceNode`, `WorkflowInstanceNode`, `InstanceStatement`,
  `KeptStatementCompile`, `ViewNode` or `WorkflowNode` remains, and no object outside the store
  reaches the store's interning table.
- Each cache that a step adds or moves states its key, its bound and the event that disposes an
  entry.
