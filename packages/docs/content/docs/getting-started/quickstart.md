---
title: 'Quickstart'
description: 'From an empty directory to a rendered frame, entirely from the CLI.'
---

This page walks from installing the CLI to exploring live telemetry in the browser. You can connect to an external ClickHouse server (or ClickHouse Cloud) or let the CLI download and supervise ClickHouse and an OpenTelemetry collector on your machine.

## Prerequisites

- **Node.js 24.15 or newer**, and a terminal.
- **macOS or Linux**, on arm64 or x64. When managing local services, the CLI downloads the ClickHouse and OpenTelemetry collector binaries for these platforms; on other platforms `noemata compose up` reports the services it cannot install. Windows is not supported — use WSL.
- A current version of Chrome, Edge, Firefox, or Safari to use the web app.
- Outbound HTTPS to `github.com`, `api.github.com`, GitHub's release-asset download hosts, and `builds.clickhouse.com` when using the managed binaries, which are fetched on first run into `~/.noemata/bin` and `~/.clickhouse/versions`. Behind a proxy, set `NODE_USE_ENV_PROXY=1` alongside `HTTPS_PROXY` so Node honours it, and point `NODE_EXTRA_CA_CERTS` at your CA bundle if the proxy terminates TLS.
- On Linux, install the `ca-certificates` package. The ClickHouse installer verifies downloads against the system CA certificates, which minimal container images omit.
- Optional: Claude Code or Codex, if you want to drive Noemata from a coding agent.

## Install

```bash
npm install -g noemata
```

This puts the `noemata` command on your `PATH`.

## Create a project

In an empty directory, run:

```bash
noemata init
```

This scaffolds a project and opens a short setup wizard, which asks you to:

- **Pick a database** — an external ClickHouse server / ClickHouse Cloud you already run, or a managed local ClickHouse binary downloaded and supervised for you.
- **Pick file storage** — the default local setup stores the deployment and drafts in this directory (`fs.local`). For a shared deployment in ClickHouse, choose **Database, drafted here** (`fs.remote.disk`) to keep files available to local agents, or **Database only** for browser-only drafts. An external ClickHouse used for `fs.remote` must support KeeperMap; the CLI configures Keeper coordination.
- **Pick a TLS mode** — `mkcert` (a locally-trusted certificate), `self-signed`, or `none`.
- **Install integrations** — Noemata detects software on your machine (for example the Claude Code binary) and offers to wire up telemetry collection and pages for it.
- **Allow edits outside the repository** — Some integrations update files outside the repository this project lives in (for example, configuring Claude Code to export telemetry to the collector). The wizard lists the files it would write and asks once; declining records [`external_edits: false`](../reference/project-config.md#integrations) and keeps every write inside the repository.
- **Install the agent skills** — when the project is a subdirectory of a repo, the skills that teach coding agents how to work in Noemata install at its root, shared by every project in it. The wizard names the directories and asks; declining records [`skills: false`](../reference/project-config.md#integrations).
- **Pick agents for the panel** — setup detects installed Codex and Claude Code executables and writes your selection to the machine's gitignored `noemata.local.json`. Sign in to each selected agent through its CLI before using the [agent panel](../reference/project-config.md#agents). Agent skills install under `.agents/skills/` and the detected hosts' skill directories.

`noemata config` re-opens this wizard later if you want to change any setting.

For a new, empty deployment, setup publishes the installed packs and creates
their managed telemetry tables. With managed ClickHouse, this finishes when
`noemata compose up` first starts the database. Attaching to an existing deployment
preserves its served revision; review `noemata status` before publishing changes.

## Start the stack

```bash
noemata compose up
```

`noemata compose up` starts the services configured for the project: the app server, plus the managed ClickHouse and collector when enabled. It writes the service configs on every run and warns when installed integration content is out of date; `noemata integration reinstall` updates that content. You can run `up` without running `noemata init` first. On the first run, `up` runs the setup wizard, lists the deployment initialization steps, and asks before applying them. Pass `--yes` to skip the confirmation. Running bare `noemata` is equivalent to `noemata compose up`.

After an integration install records a pack's base, later installs restore its files from source, including local edits and deletions. A pack without a recorded base is adopted as-is. Customize packs with `.overrides.json` files or files of your own in the pack directory (see [Ownership, overlays & version control](../workspace/ownership-and-git.md#pack-ownership)).

The app is served at `https://localhost:3210` by default (over HTTPS when TLS is `mkcert` or `self-signed`), and opens in your browser when run from an interactive terminal.

Three packs are always installed: **`@noemata`** (Noemata's self-monitoring pages plus these docs under `@frames/@noemata/docs/`), **`@opentelemetry`** (the OpenTelemetry semantic layer and entity pages for services, traces, logs, and hosts), and **`@clickhouse`** (views and pages over ClickHouse's `system.*` tables).

## Open a page

Open the navigation sidebar or press `Cmd + K` to jump to an existing frame or page.

## Get live data flowing

If your external ClickHouse already receives OpenTelemetry data, your pages will query it immediately. When using the managed collector, enabled integrations configure their collector inputs during setup. For your own applications, point your OTLP exporter at the collector (`http://localhost:4318` for HTTP or `localhost:4317` for gRPC, e.g. `OTEL_EXPORTER_OTLP_ENDPOINT=http://localhost:4318`). See [Send telemetry](../connect-data/send-telemetry.md).

Noemata also exports its own server, browser, scheduler, and query telemetry to the collector so you can inspect platform health and query cost under `@noemata`.

## Useful commands

```bash
noemata compose status     # service health
noemata validate           # check schemas and references
noemata test               # check frames and workflows against the live backend
noemata compose stop       # stop the stack
```

## Next

- [Frames](../frames/index.md) — define views, entities, and measures over your data.
- [Pages](../pages/index.md) — compose blocks and expressions into interactive pages and notebooks.
- [Integrations](../integrations/index.md) — enable built-in integrations or add packages from npm.
- [Connect your data](../connect-data/index.md) — connect external ClickHouse, configure authentication, and manage OTLP ingestion.
- [Workspace](../workspace/index.md) — projects, storage modes (`fs.remote` and `fs.local`), and publishing revisions.
- [CLI commands](../reference/cli-commands.md) — the full command reference.
