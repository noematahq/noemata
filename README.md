# Noemata

Noemata is an agent-native Observability platform. What that means in practice:

- Noemata uses agent-native primitives such as files, JSON Schema, and revisions to make it easy for agents to make changes, and for you to review those changes.
- It can create much more specific UIs for your visualization needs. Think apps, not dashboards.
- Its semantic layer allows you to define entities, their signals, SLOs, and alerts. It also separates storage from queries, which means you can optimize for storage, without making any changes to how you query your data.
- It has built-in accelerators (rollups, projections, stored columns) that can be applied without changing any of your queries.
- OpenTelemetry is supported out of the box. Services, hosts, and Kubernetes data are automatically visualized and monitored.
- You can use your local harness for the in-application agent panel and connect it to workflows.
- Integrations for Claude Code, Codex, ClickHouse and more.

Simply connect it to a ClickHouse instance and an OTel collector, or have Noemata manage it for you.

## Quickstart

Requirements: Node.js 24.15 or newer on macOS or Linux (arm64 or x64). Windows is not supported; use WSL.

```bash
npm install -g noemata
mkdir my-project && cd my-project
noemata init
noemata compose up
```

`noemata init` opens a setup wizard. By default, `noemata compose up` downloads and runs a local ClickHouse server and OpenTelemetry collector, then starts the Noemata server. The [quickstart](https://noemata.sh/docs/getting-started/quickstart/) explains these steps and how to use an external ClickHouse server or collector.

`noemata@canary` installs the latest build of the next minor release. See [Versions](https://noemata.sh/docs/workspace/upgrading/#versions) before using it.

## Documentation

The documentation is at [noemata.sh/docs](https://noemata.sh/docs/). Its source is in [`packages/docs/content/docs`](packages/docs/content/docs).

- [Connect a database](https://noemata.sh/docs/connect-data/connect-a-database/): managed or external ClickHouse.
- [Send telemetry](https://noemata.sh/docs/connect-data/send-telemetry/): the managed or an external OpenTelemetry collector.
- [CLI commands](https://noemata.sh/docs/reference/cli-commands/) and [project configuration](https://noemata.sh/docs/reference/project-config/).

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). To report a security vulnerability, follow [SECURITY.md](SECURITY.md) instead of opening a public issue.

## License

Apache License 2.0. See [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES](THIRD_PARTY_NOTICES).

ClickHouse is a registered trademark of ClickHouse, Inc. (https://clickhouse.com/). OpenTelemetry and Kubernetes are registered trademarks of The Linux Foundation. Claude and Claude Code are trademarks of Anthropic, PBC. Codex and OpenAI are trademarks of OpenAI. Grafana is a trademark of Grafana Labs. Docker is a trademark of Docker, Inc. All other trademarks belong to their respective owners. Noemata is not affiliated with or endorsed by any of them.
