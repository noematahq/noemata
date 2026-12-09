# Workflow testing

Run commands from the repository root after `pnpm install`.

## Current-state and scheduler tests

```sh
pnpm test:run packages/workflows --reporter=dot
NOEMATA_CH_ENGINE=chdb pnpm test:integration packages/clickhouse/src/server/workflows \
  --reporter=dot
```

The unit suites cover consumed occurrences, concurrent admission, stale
publication, state expiry, cancellation during payload writes, initialization
continuation across multiple yielding steps without repeating completed effects,
current-format-only storage, and best-effort run telemetry. Detector integrations verify state
chaining and emitted records through the execution pool and file-backed state.

## KeeperMap coordination and publication

```sh
NOEMATA_CH_ENGINE=docker pnpm vitest run \
  -c packages/clickhouse/src/server/vitest.integration.config.ts \
  coordination/keeper --reporter=dot
```

Docker is required. The harness starts ClickHouse with embedded Keeper and removes
its containers and volumes on teardown. The tests cover lease expiry, competing
admissions, atomic current-record updates, stale publication rejection, and
current records surviving coordination cleanup. The chDB backend skips Keeper
tests because it cannot verify KeeperMap.

## Process termination and quorum loss

```sh
NOEMATA_KEEPER_FAILOVER=1 pnpm vitest run \
  -c packages/clickhouse/src/server/vitest.integration.config.ts \
  coordination/keeper_process_failover --reporter=dot
```

This opt-in suite creates its own ClickHouse server and three Keeper voters,
independently of `NOEMATA_CH_ENGINE`. Docker assigns an isolated loopback port.

- Kill an executing worker with `SIGKILL`, restart ClickHouse, and start a fresh
  worker. Verify that an admitted occurrence without a committed continuation is
  skipped, uncommitted progress is absent, the next occurrence uses committed
  detector state, and an old writer is rejected. If the worker committed a
  continuation before the kill, another instance can admit that continuation
  under the same occurrence and run ID.
- Kill the Keeper leader and one follower. Verify lease acquisition fails and
  the active dispatcher aborts without emitting. Restore quorum and verify the
  next occurrence completes once from the previous committed state.

Containers, volumes, networks, temporary configurations, and child processes are
test-owned and removed on teardown. The fixture uses a literal workflow and a
controlled waiting execution to observe lease-loss cancellation.

These checks do not establish exactly-once delivery, inferred crash reporting,
or behavior during every possible network partition. Production is not modified.
