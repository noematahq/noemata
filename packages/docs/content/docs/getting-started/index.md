---
title: 'Getting started'
description: 'Install the CLI, run `noemata compose up`, and open your first live page.'
---

Noemata connects to an existing ClickHouse instance (or ClickHouse Cloud) or runs a self-contained stack on your machine. Install the CLI and start the stack:

```sh
npm install -g noemata
noemata compose up
```

On the first run, `noemata compose up` walks you through a short setup wizard: you can point it at an external ClickHouse server or let it download and supervise a local ClickHouse binary and OpenTelemetry collector. It detects the tools you already run, offers to configure their telemetry collection, installs semantic layers and pages for them, and opens the UI in your browser.

## Exploring Noemata

The sidebar opens on first load with the installed pages — service inventories, host and runtime views, ClickHouse health, and Noemata's own telemetry. Press `Cmd + K` or click the search icon in the header to jump to any page or entity route. To build or customize views and pages, see [Frames](../frames/index.md) and [Pages](../pages/index.md).

## Next

- [Quickstart](quickstart.md) — what the setup wizard configures, how to get telemetry flowing, and the day-to-day CLI commands.
- [Run the demo](demo.md) — deploy the OpenTelemetry demo shop in a local Kubernetes cluster and explore its services, traces, and detections.
- [Connect your data](../connect-data/index.md) — connect to an external ClickHouse or ClickHouse Cloud, configure user authentication, and ingest OTLP telemetry.
- [Frames](../frames/index.md) — how Noemata models entities and views over your database tables.
- [Project config](../reference/project-config.md) — every setting in `noemata.json`.
