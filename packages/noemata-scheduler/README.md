# @noemata/noemata-scheduler

Constructs the deployment's workflow scheduling service.

## Responsibilities

- Select workflow definitions from published revisions and local drafts.
- Assemble frame caches, workflow state storage, coordination, execution, and telemetry delivery.
- Store local workflow state and coordination on disk for `fs.remote` projects with a disk draft (`createLocalAreaStorage` in `deployment`).
- Start scheduling, retry initial definition reads, and stop accepted work on disposal.

## Lifecycle and boundaries

Call `createWorkflowScheduler` after [deployment](../deployment/README.md) startup checks pass. Supply the resolved tenant config, shared channels and watchers, and any worker-backed execution or delivery implementations. Call `start()` on the returned service and `dispose()` before closing deployment resources.

The factory returns `null` when scheduling is disabled, the DB backend is unsupported, or a coordinator is unavailable. Scheduled runs connect as the database instance identity (`db.clickhouse.instance_identity`). Invalid workflow selection fails startup.

Workflow execution, scheduler algorithms, and delivery primitives belong in `workflows`. File-layer construction and shared resources belong in `deployment`. HTTP inspection routes belong in [noemata-api](../noemata-api/README.md). Process composition and worker-pool ownership belong to the caller. This package has no HTTP server or UI dependency.

## Checks

Run `pnpm all` and `pnpm test:run packages/noemata-scheduler packages/workflows --reporter=dot` from the repository root.
