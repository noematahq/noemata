---
title: 'Integrations'
description: 'Integrations connect the software you run to Noemata — configuring collection and installing semantic layers, pages, and workflows.'
---

An **integration** connects software you run to Noemata. It configures telemetry collection and installs a **frame pack** containing views, pages, workflows, and database resource declarations for that software.

Noemata maintains the integrations and frame packs named after third-party products, such as `@opentelemetry`, `@clickhouse`, `@claude_code`, and `@codex`. Noemata is not affiliated with or endorsed by the owners of those products.

## What an integration installs

When you enable an integration, it can:

- **Configure collection** — add receivers to the [collector](../connect-data/send-telemetry.md), such as a log-file receiver, host metrics scraper, or Prometheus scraper.
- **Edit the source's config** — point the application at the collector. Setup asks before writing a config file outside the repository and records the answer as `integrations.external_edits`.
- **Install a frame pack** under `@frames/` — the views, pages, and workflows you browse in the app. A shipped integration installs at `@frames/@<id>/`, and an integration from an npm package at `@frames/<id>/`.
- **Write editor skills** into your coding agents (gated by `integrations.skills` — see [Using agents](../agents/index.md)).

`noemata init`, `noemata config`, and `noemata integration add` install the integrations. Run [`noemata integration reinstall`](../reference/cli-commands.md#integration) to install them again, for example after upgrading Noemata. `noemata compose up` writes the collector configuration for the enabled integrations on every start, but does not reinstall their content. After an install records a pack's base, later installs restore its files from source, including local edits and deletions. A pack without a recorded base is adopted as-is. See [Ownership, overlays & version control](../workspace/ownership-and-git.md) for how to customize a pack.

If detection fails, Noemata still applies the integration's file edits, installs its frame pack, and writes its collector component definitions. The integration's collector pipelines stay inactive until detection succeeds. A stopped dependency does not prevent the collector from starting.

## The always-installed integrations

Three integrations are **required**. They install in every project and the wizard does not offer to turn them off. Other shipped packs build on their views. None requires a collector.

- **[`@noemata`](noemata.md)** — Noemata's own content: these docs, plus self-monitoring pages over Noemata's own telemetry.
- **[`@opentelemetry`](opentelemetry.md)** — the OpenTelemetry semantic layer that OTel-based pages and workflows build on, plus entity pages for services, traces, logs, and hosts.
- **`@clickhouse`** — self-monitoring for the project's ClickHouse through its `system.*` tables. `@noemata` reads query cost through its views.

The optional **[`@otel_collector`](otel_collector.md)** pack builds a health page and detections from collectors' self-reported metrics and logs. The managed collector sends this data by default. Other collectors need [additional configuration](otel_collector.md#prerequisites).

## Optional integrations

Beyond the three required packs and `@otel_collector` above, the setup wizard ([`noemata config`](../reference/cli-commands.md#config)) currently offers:

- **[Claude Code](claude_code.md)** — session transcripts and native OTLP telemetry. Its settings (`redact_content` and the frame-validation hook) are on its page. Enabling Claude Code also enables `hostmetrics`.
- **[Codex](codex.md)** — native OTLP logs and metrics plus thread transcripts, with usage, work, extensibility, reliability, tool, MCP, skill, and thread pages. Enabling Codex also enables `hostmetrics`.
- **Host Metrics** (`hostmetrics`) — this machine's CPU, memory, disk, filesystem, network, load, paging, and process metrics. It ships no pages; the `@opentelemetry/hosts` pages show every reporting host.
- **[Vitest](vitest.md)** — pages for test runs exported by the `@noemata/vitest-instrumentation` reporter, with run results, test failures, slow and flaky tests, and module import times. Add the reporter to each repository's Vitest config.

Integrations that detect specific software are offered only when detection succeeds. Host Metrics is always available. Codex has no settings beyond enabling it. Claude Code's settings are on its own page, and Host Metrics' settings are in [Choosing what a metrics integration collects](#choosing-what-a-metrics-integration-collects) below.

Integrations published as npm packages, such as **Docker** (`@noemata/integration-docker`, per-container CPU, memory, network, and block-I/O metrics), are installed with [`noemata integration add`](#installing-integrations-from-npm) rather than offered by the wizard.

## Enabling and disabling

The wizard ([`noemata config`](../reference/cli-commands.md#config)) is the usual way to change what is installed. In `noemata.json`, integrations live under the top-level `integrations` key:

```json
{
  "integrations": {
    "packages": { "@noemata/integration-docker": {} },
    "installed": { "opentelemetry": {}, "docker": {} },
    "skills": true,
    "external_edits": true
  }
}
```

- `packages` — the npm packages installed into the project that contribute integrations, by package name. `noemata integration add` records a package here; the integrations Noemata ships need no entry. A package's entry holds its options, today `trusted` (see [Trusting a package](#trusting-a-package)).
- `installed` — enabled integrations, keyed by id. Every integration declares its id in its package's manifest: `claude_code` for a shipped integration, `docker` for `@noemata/integration-docker`. Required integrations install even when omitted. Enabling `claude_code` or `codex` also enables `hostmetrics`, which does not need its own entry. Each id's value contains that integration's settings.
- `skills` — whether integrations install editor skills and which hosts receive them (see [Using agents](../agents/index.md)). The wizard asks before installing skills above the project directory and records a decline here.
- `external_edits` — whether an integration install may write outside the repository this project lives in (e.g. `~/.claude/settings.json`). The wizard asks once, when an integration you enable writes there, and records a decline here; every later install reads it. When an install changes a file outside the repository it warns, naming each one.
- `remove_orphans` — whether an integration install may also delete pack files left behind: an integration that is no longer enabled, or one still enabled that no longer ships a pack. Off by default.

`noemata init`, `config`, `integration add`, `integration remove`, and [`integration reinstall`](../reference/cli-commands.md#integration) install the integrations' frame packs, skills, and file edits. `noemata compose up` writes the collector configuration and warns when the installed content is out of date. To limit one install, use the [configuration flags](../reference/cli-commands.md#configuration-flags) `--no-skills` or `--no-external-edits`.

## Installing integrations from npm

Integrations can be published as npm packages. The [`@noemata/integration-sdk` README](https://www.npmjs.com/package/@noemata/integration-sdk) describes the package format. Install a package in the project directory with:

```sh
noemata integration add @noemata/integration-docker
```

Without a version, `noemata integration add` installs the newest stable release whose Noemata compatibility and SDK peer ranges admit the running versions. If published releases declare compatibility ranges and none admits the running versions, the command exits with an error. Add `@<version>` to install a specific version. Pass a path to link a local checkout for development, or pass an integration id such as `clickhouse` to enable an available integration.

A package can provide several integrations with separate ids. Adding the package prints its ids; run `noemata integration add <id>` to enable one. `@noemata/integrations` provides the shipped integrations and has its own release version. Installing it replaces the CLI's bundled copy for the project.

Each id belongs to one integration. `noemata integration add` exits with an error and leaves `noemata.json` unchanged when the package shares an id with a shipped integration or another installed package, or when `@frames/<id>/` already contains files that no integration installed. If `noemata.json` lists two packages with the same id, Noemata loads neither and reports both packages; a shipped integration keeps its id. `noemata integration list` shows the reason.

An installed package is always enabled: unlike the integrations Noemata ships, it is never offered as a choice by the wizard, and its pages and collector configuration are written whether or not the software it observes is present. When that software is missing, the package's own collector pipelines stay inactive until a later `compose up` finds it, as for any other integration.

`noemata integration list` shows each enabled integration's source and load status. Noemata skips a package when its version range excludes the running version, a required integration is missing, its settings fail schema validation, or its package files cannot be read. The output gives the reason. A skipped package keeps its existing frame files. `noemata integration remove <package>` uninstalls the package and removes its `installed` entry. Its frame files remain until `remove_orphans` is enabled.

Frame packs from npm install at `@frames/<id>/`: `@noemata/integration-docker` declares the id `docker` and lands at `@frames/docker/`. Directories that start with `@` are reserved for the packs Noemata ships. Managed, ownership, and orphan removal apply to packs from npm exactly as to the shipped ones.

### Trusting a package

A package installed from npm runs code on your machine when Noemata installs integrations or writes the collector configuration, and can propose edits to files outside the repository, such as an application's own configuration under your home directory. Those edits are off for every npm package until its entry under `integrations.packages` sets `trusted`:

```json
{
  "integrations": {
    "packages": { "@noemata/integration-docker": { "trusted": true } }
  }
}
```

The wizard asks when a package you install first proposes such an edit, listing the files it would write, and sets `trusted` on the package if you agree. Until then the install skips the edit and prints what it would have written and the setting that allows it. `external_edits` still applies: with it off, no integration writes outside the repository, trusted or not. Edits inside the repository, frame packs, and skills need no trust; the package manager already installed the package into the project, and those writes stay within it.

## Choosing what a metrics integration collects

An integration collects its source's **whole** metric catalogue rather than the subset today's pages happen to render — so the question you ask next has data behind it. The only things left out are metrics that restate one already collected (a utilization gauge is its counter divided by itself, which a view expression does at query time) and a couple of families whose cost scales with something other than the number of machines.

Those exceptions are named knobs under the integration's own key, each describing what it observes rather than a volume tier:

```json
{
  "integrations": {
    "installed": {
      "hostmetrics": { "metrics": { "process_details": true, "hugepages": false } },
      "docker": { "metrics": { "per_core_cpu": true } }
    }
  }
}
```

- **`hostmetrics.receiver`** — When this entry is present, `enabled` (required) controls host collection, including when `claude_code` or `codex` is installed. `collection_interval` sets the interval between scrapes as a duration such as `"1m"` (default `"30s"`; units `ms`, `s`, `m`, `h`, `d`). Set individual `scrapers` to `false`, for example `"scrapers": { "process": false }`. Without a `receiver` entry, every scraper runs every 30 seconds.
- **`hostmetrics.metrics`** — `cpu_frequency`, `hugepages` and `conntrack` are collected by default and take `false`. `process_details` (per-process uptime, context switches, page faults, disk operations, pending signals) is **off** by default and takes `true`: it is per-PID, and one such metric costs roughly 100k rows an hour on a busy machine.
- **`docker.metrics`** (`@noemata/integration-docker`) — `cgroup_memory` (raw cgroup memory accounting) and `block_io_details` (queue depth, merges, service and wait time) are collected by default and take `false`. `per_core_cpu` is **off** by default and takes `true`: it is the one container metric that scales with cores × containers.

A metric your platform does not support costs nothing — the receiver emits no rows for it — so these defaults are the same everywhere.

## In this section

- **[OpenTelemetry](opentelemetry.md)** — base views and entity pages for services, traces, logs, and hosts.
- **[Claude Code](claude_code.md)** — session transcripts, native OTLP events, redaction, and edit hooks.
- **[Codex](codex.md)** — OTLP logs, metrics, and thread transcripts.
- **[OTel Collector](otel_collector.md)** — health page and detections for OpenTelemetry collectors, managed or not.
- **[Noemata](noemata.md)** — self-monitoring pages and component views over Noemata itself.
