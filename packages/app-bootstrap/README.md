# @noemata/app-bootstrap

Provides the process entry-point helpers shared by Noemata commands and servers.

## Responsibilities

- Parse command options and positionals, format help, and report usage errors.
- Apply logging flags through the telemetry environment overrides.
- Load telemetry configuration, initialize the server telemetry handle, and register its shutdown.
- Supply the callback with its logger, typed arguments, and telemetry resource attributes.
- Supply full application configuration when the callback uses `runWithAppConfig`.
- Emit the readiness sentinel consumed by the CLI's service supervisor.

## Entry points

| Import path                                     | Use                                                  |
| ----------------------------------------------- | ---------------------------------------------------- |
| `@noemata/app-bootstrap/run.ts`                 | Run a command with arguments and telemetry.          |
| `@noemata/app-bootstrap/run_with_app_config.ts` | Run a callback that also needs `AppConfig`.          |
| `@noemata/app-bootstrap/types.ts`               | Declare command options and callback argument types. |
| `@noemata/app-bootstrap/ready_signal.ts`        | Emit or recognize the readiness sentinel.            |

## Boundaries

Configuration discovery and loading belong in [app-config](../app-config/README.md). Telemetry configuration and SDK behavior belong in [telemetry](../telemetry/README.md). This package depends on those owners and has no direct dependency on `specs`, `workspace`, or `dev-cli`.

Keep command dispatch, server construction, database access, workflow execution, and deployment operations in the application callback. Register application resource cleanup through telemetry's `onShutdown`; emit readiness only after those resources are ready.

## Process lifetime and exit codes

- `run` and `runWithAppConfig` supply a process lifetime `signal`. It aborts when shutdown starts, including SIGINT and SIGTERM. Returning from the startup callback leaves the signal active for services that keep running.
- SIGINT exits with 130; SIGTERM exits with 143. Shutdown waits for the callback to settle before flushing telemetry, within the existing shutdown-hook timeout. Cancellation from the process signal produces no fatal log.
- Set `process.exitCode` for an ordinary command result. Natural shutdown preserves that code. Throw `GracefulExitError` after reporting a deliberate exit; its code is used without a fatal log.
- Unexpected failures log at fatal level and exit with a nonzero code, even when `process.exitCode` was 0.
- Use `args: []` when a callback owns argument parsing. The default is `process.argv.slice(2)`.

## Development telemetry

`run` detects development context before initializing telemetry and supplies the same context to its callback and `runWithAppConfig`. TypeScript source inside the Noemata monorepo defaults `telemetry.environment` to `development`; compiled bundles and processes outside a source checkout default to `production`. Linked worktrees add the `noemata.worktree.name` resource attribute. Main checkouts and source archives omit it. Configuration files and environment variables override these defaults. Explicit server telemetry overrides retain their precedence.
