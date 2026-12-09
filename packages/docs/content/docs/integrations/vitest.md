---
title: 'Vitest'
description: 'Export Vitest test runs to Noemata with the @noemata/vitest-instrumentation reporter, and what the @vitest pages show.'
---

The Vitest integration installs the `@vitest` pages for runs exported by the [`@noemata/vitest-instrumentation`](https://www.npmjs.com/package/@noemata/vitest-instrumentation) reporter. Add the reporter to each repository's Vitest config. The reporter sends OTLP to the collector's shared receiver; the integration needs no collector configuration.

## What it collects

The reporter runs in Vitest's main process and exports each run as one trace:

- **A `vitest run` span** with the run result and its passed, failed, and skipped test counts.
- **A span for each test module**, named after its path relative to the Vitest root, with `test.suite.name`, `test.suite.run.status`, test counts, the time spent importing the module and its setup files, and the time spent running its hooks and tests.
- **A span for each test that passed or failed**, with `test.case.name`, `test.case.result.status`, retries, the flaky flag, and an `exception` event for each error. Skipped and todo tests are only counted on the module span.
- **Three histograms in seconds**: `vitest.test.duration`, `vitest.module.duration`, and `vitest.run.duration`. They use delta temporality.

The resource has `service.name` `vitest`, the Vitest version, the Git branch, commit, and repository, and the Vitest root directory. The package README lists every attribute.

## Set up the reporter

Install the reporter in the repository whose tests you want to see:

```sh
npm install --save-dev @noemata/vitest-instrumentation
```

Add it next to Vitest's default reporters in the root Vitest config:

```ts
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: [...configDefaults.reporters, '@noemata/vitest-instrumentation'],
  },
});
```

- **Endpoint.** The reporter sends OTLP/HTTP protobuf to `http://localhost:4318`, the collector's default OTLP HTTP port. Set `OTEL_EXPORTER_OTLP_ENDPOINT` when your collector listens elsewhere.
- **`--reporter` replaces the config.** A `--reporter` flag on the command line replaces the configured reporters. Add `--reporter=@noemata/vitest-instrumentation` to such commands.
- **Links to the process that started the run.** Each run is its own trace. When `TRACEPARENT` is set, the run span links to the span identified by that context. Claude Code sets `TRACEPARENT` for the commands it runs, so a test run started by Claude Code links to the tool call that ran it. The `@claude_code` session page lists these runs under Linked spans.
- **No collector.** An unreachable collector does not fail the run. The reporter drops telemetry it cannot export after the 1 s default timeout.
- **Turning it off.** `OTEL_SDK_DISABLED=true` turns the reporter off. Vitest also passes the variable to test workers.

## Enable the pages

Enable the integration in `noemata.json`:

```json
{
  "integrations": {
    "installed": { "vitest": {} }
  }
}
```

Then run `noemata integration reinstall`. The `@frames/@vitest/README.md` data reference describes each page and the measures behind it.

## Detections

The pack enables four detection rules:

- **Failing on the default branch.** A test whose latest result on the default branch is a failure.
- **Flaky test.** A test that passed after a retry in the last 24 hours, on any branch.
- **Module load errors.** A test module whose latest run on the default branch failed to load.
- **Import time step.** A test module whose median import time on the default branch steps up.

Each rule tracks tests and modules separately by Vitest project. A test that
runs in both a browser and a server project has a separate alert in each.
The `@vitest` page shows the alerts and changes of these rules above the runs.

The default branch is the `origin` remote's default branch, which the reporter reads from `origin/HEAD`. Runs without it count `main` and `master`. Runs on a detached HEAD, such as most CI checkouts, don't count as default-branch runs.
