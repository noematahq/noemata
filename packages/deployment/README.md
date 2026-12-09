# @noemata/deployment

Provides deployment resources shared by API servers, schedulers, and CLI commands.

## Responsibilities

- Resolve tenant configuration, standing request identities, and authentication usernames.
- Construct DB channels, file layers, revision storage, and disk watcher pools.
- Check deployment schema and publication state before serving data.
- Reconcile drafts on disk with published revisions.
- Publish drafts with shared static and online frame validation.
- Resolve the collector endpoint used by HTTP proxying and scheduled delivery.

## Lifecycle and boundaries

`createDeploymentRuntime` allocates one set of channels, watchers, and request file layers for a process. `start()` checks the deployment and starts disk reconciliation once; multiple components may call it. Pass the process shutdown signal to cancel pending startup checks and disk reconciliation before waiting for component shutdown. Pass `null` when the owner cancels only through `dispose()`. Shared file layers and DB channels remain available until `dispose()` aborts their lifetime, waits for pending writes, and closes watchers and channels once.

The process stops its API and scheduler before disposing this runtime. A component must not close these shared resources. Each scheduler owns the storage and frame caches it opens over the runtime's channels and watchers.

HTTP routes belong in [noemata-api](../noemata-api/README.md). Scheduler assembly belongs in [noemata-scheduler](../noemata-scheduler/README.md). Workflow execution belongs in `workflows`. Config discovery and loading belong in [app-config](../app-config/README.md). Keep HTTP frameworks, UI assets, worker pools, and process startup out of this package.

## Publication

`publishDeployment` accepts the host's draft, history, author, resource checks, lazy engine factory, installation callback, and lifetime signal. Validation defaults to static; online rendering runs only after static validation passes. Disabling validation does not disable installation. The result contains the publication outcome, structured validation diagnostics, and a plan of workflow definition changes between the proposed and served revisions. Workflow planning reads the captured revision through `PlannedDeploymentLayer`; later draft edits do not change its input. It resolves templates and overrides, excludes local files, and treats `enabled: false` or `schedule: false` as unscheduled. Resolution errors make the comparison unavailable; the returned issues identify the affected revision and path.

The CLI owns conflict prompts, terminal reporting, and its database context. Its rendering connection retains the query timeout and concurrency settings; installation uses the resource-statement timeout. The API owns authentication, response mapping, and change notifications. Both supply the existing deployment ledger. Hosts close their engines and channels. API publication uses the server lifetime so client disconnection does not interrupt an accepted publication.

`serializeResourcePlan` converts installer steps into JSON-safe descriptions, grants, execution phases, and retirement targets. The API captures the existing installer callback for both preview and publication; it does not run a second resource plan. A resource plan is `null` if installation planning was not reached or no installer is configured. A workflow plan is `null` if unresolved conflicts refused publication before planning.

Head recovery remains a separate operation over a stored revision.

## Checks

Run `pnpm all` and `pnpm test:run packages/deployment --reporter=dot` from the repository root.

`createDBChannel` constructs one Node-side channel from `DBConnectionConfig`. Supply coordination explicitly (`none`, local storage, or database coordination with the deployment database). Each connection of the channel coordinates with its own account. Set `probe: false` for initialization without network I/O, or `probe: true` to read server keep-alive settings. Supply the caller's signal, or `null` to use only the probe deadline. The caller closes the channel. `createDBChannels` adds deployment coordination policy and address-based pooling around this factory.
