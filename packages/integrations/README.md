# @noemata/integrations

The integrations that ship with Noemata: the `noemata` content pack (docs, skills, self-monitoring), the OpenTelemetry semantic layer and dashboards, OTel Collector health, Claude Code, Codex, ClickHouse, the host-metrics collector, and Vitest test runs. Every `noemata` install carries a copy of this package, so nothing has to be installed to use them.

The package has its own release version. Install it in a project to select an integrations release:

```sh
noemata integration add @noemata/integrations
```

Without a version, the command installs the newest stable release whose Noemata compatibility and SDK peer ranges admit the running versions. Add `@<version>` to install a specific release.

The project then loads the installed copy in place of the built-in one. The ids under `integrations.installed` in `noemata.json` (`claude_code`, `codex`, `otel_collector`, `hostmetrics`, `vitest`) keep working. `noemata`, `opentelemetry`, and `clickhouse` are always enabled. Remove the package to return to the built-in copy.

Each integration's `README.md` describes what it collects; each `frames/README.md` describes the data its pack defines. The manifest in `package.json` lists every integration with its assets and settings schema. See [`CONTRIBUTING.md`](CONTRIBUTING.md) for how this package is built and published, and [Integrations](https://noemata.sh/docs/integrations/) for how a project enables them.
