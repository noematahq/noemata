# @noemata/vitest-instrumentation

A [Vitest](https://vitest.dev) reporter that exports test runs to OpenTelemetry. It supports Vitest 4.0.17 and later 4.x releases and Vitest 5. Each run has a trace with spans for the run, each test module, and each test that passed or failed. Three delta histograms record test, module, and run durations. Attribute names follow the OpenTelemetry [`test.*`](https://opentelemetry.io/docs/specs/semconv/registry/attributes/test/) and [`vcs.*`](https://opentelemetry.io/docs/specs/semconv/registry/attributes/vcs/) semantic conventions.

The reporter runs in Vitest's main process. Test workers do not load an OpenTelemetry SDK.

## Setup

```sh
npm install --save-dev @noemata/vitest-instrumentation
```

Add the reporter next to Vitest's default reporters:

```ts
import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    reporters: [...configDefaults.reporters, '@noemata/vitest-instrumentation'],
  },
});
```

A command-line `--reporter` flag replaces the reporters in the config. Include this reporter when setting reporters on the command line:

```sh
vitest run --reporter=dot --reporter=@noemata/vitest-instrumentation
```

In a config with `projects`, set `reporters` in the root config. Vitest ignores `reporters` in a project config.

## Configuration

The reporter sends OTLP/HTTP protobuf and reads the standard OpenTelemetry environment variables:

| Variable                                                                                                    | Effect                                                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_HEADERS`, and the other `OTEL_EXPORTER_OTLP_*` variables | Where and how to export, including per-signal endpoints and headers and `OTEL_EXPORTER_OTLP_COMPRESSION=gzip`. The default endpoint is `http://localhost:4318`. |
| `TRACEPARENT`, `TRACESTATE`                                                                                 | The run span links to the span identified by this W3C trace context, such as a CI job or an agent's tool call. An invalid value adds no link.                   |
| `OTEL_SERVICE_NAME`, `OTEL_RESOURCE_ATTRIBUTES`                                                             | Override or add resource attributes. The default `service.name` is `vitest`.                                                                                    |
| `OTEL_TRACES_EXPORTER=none`, `OTEL_METRICS_EXPORTER=none`                                                   | Turn off spans or metrics. The value is case-insensitive.                                                                                                       |
| `OTEL_TRACES_SAMPLER`                                                                                       | Samples spans, for example `always_off`. Metrics are not sampled.                                                                                               |
| `OTEL_SPAN_ATTRIBUTE_COUNT_LIMIT`, `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT`                                      | Limit the number of attributes per span and truncate attribute values.                                                                                          |
| `OTEL_SDK_DISABLED=true`                                                                                    | Turns the reporter off. The value is case-insensitive. Vitest passes the variable to test workers, so it also reaches the code under test.                      |

- The reporter sends only OTLP/HTTP protobuf. It ignores `OTEL_EXPORTER_OTLP_PROTOCOL` and every `OTEL_TRACES_EXPORTER` or `OTEL_METRICS_EXPORTER` value other than `none`, such as `console`.
- A malformed `OTEL_EXPORTER_OTLP_ENDPOINT`, such as a URL without a scheme, falls back to `http://localhost:4318` without a message.
- An unreachable collector doesn't fail the run. Exports time out after 1 s by default, so a run without a collector ends about 1 s later than a run without the reporter. Set `OTEL_EXPORTER_OTLP_TIMEOUT` to change the timeout. The reporter prints nothing when an export fails.

To export elsewhere, pass trace and metric exporters in code. The metric exporter must use delta temporality. The package's default export is also `OpenTelemetryReporter`.

```ts
import { OpenTelemetryReporter } from '@noemata/vitest-instrumentation';

export default defineConfig({
  test: {
    reporters: ['default', new OpenTelemetryReporter({ traceExporter, metricExporter })],
  },
});
```

The reporter also takes these options when it is named by string:

```ts
reporters: ['default', ['@noemata/vitest-instrumentation', { traceExporter, metricExporter }]],
```

## Resource

The reporter reads the resource once per Vitest instance. In watch mode, reruns keep the commit and branch from the first run until Vitest restarts, such as after a config change.

| Attribute                                                                               | Value                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `service.name`                                                                          | `vitest`                                                                                                                                                                     |
| `service.version`                                                                       | The Vitest version.                                                                                                                                                          |
| `telemetry.sdk.name`, `telemetry.sdk.language`, `telemetry.sdk.version`                 | The OpenTelemetry SDK.                                                                                                                                                       |
| `vcs.ref.head.revision`, `vcs.ref.head.name`, `vcs.ref.head.type`                       | The checked-out commit and branch. A detached HEAD has no name or type.                                                                                                      |
| `vcs.repository.url.full`, `vcs.repository.name`, `vcs.owner.name`, `vcs.provider.name` | From the `origin` remote, without credentials or a `.git` suffix. An HTTP(S) remote keeps its scheme and a non-default port. An SSH remote becomes an HTTPS URL on its host. |
| `vitest.root`                                                                           | Absolute path of the Vitest root directory.                                                                                                                                  |
| `vitest.watch`                                                                          | Whether Vitest runs in watch mode.                                                                                                                                           |
| `vitest.vcs.default_branch`                                                             | The `origin` remote's default branch, from `origin/HEAD`.                                                                                                                    |
| `host.name`, `host.arch`, `host.id`                                                     | From the OpenTelemetry host detector. `host.id` is the machine ID.                                                                                                           |
| `os.type`, `os.version`                                                                 | From the OpenTelemetry OS detector.                                                                                                                                          |

The instrumentation scope of every span and metric is `@noemata/vitest-instrumentation` with the package version.

## Spans

Every span has kind `INTERNAL`. A span gets status `ERROR` and `error.type` when its run, module or test failed. Each error becomes an `exception` event.

**`vitest run`** spans one test run and is the root span of the run's trace. Watch mode starts a new trace for every rerun. When `TRACEPARENT` is set, the run span has one span link to the span it identifies. Claude Code, for example, sets `TRACEPARENT` to the span of the tool call that ran Vitest.

| Attribute                                                                                       | Value                                                                                                                                                                                            |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `vitest.run.result`                                                                             | `passed`, `failed` (a test or module failed, or an error occurred outside the tests), or `interrupted` when `--bail` or a watch-mode cancellation stops the run.                                 |
| `vitest.run.module_count`                                                                       | Number of test modules in the run, including modules that never started.                                                                                                                         |
| `vitest.run.passed_test_count`, `vitest.run.failed_test_count`, `vitest.run.skipped_test_count` | Test counts. Skipped includes todo tests.                                                                                                                                                        |
| `error.type`                                                                                    | `interrupted` when Vitest stops the run early; otherwise `unhandled_error` for errors outside tests; otherwise `test_failure` for failed tests or modules. The first matching condition applies. |

**Test module spans** are named after the module path relative to the Vitest root, such as `src/math.test.ts`. The span covers the four setup phases and the module's hooks and tests. A test module maps to a test suite in the semantic conventions. Modules that never started, for example after `--bail`, get no span.

| Attribute                                                                                                                                      | Value                                                                                                                                                                  |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `test.suite.name`                                                                                                                              | The module path relative to the Vitest root.                                                                                                                           |
| `test.suite.run.status`                                                                                                                        | `success`, `failure`, `skipped` (every test skipped), or `aborted` when the module has unfinished tests after cancellation. A failure takes precedence over `aborted`. |
| `code.file.path`                                                                                                                               | Absolute module path.                                                                                                                                                  |
| `vitest.project.name`                                                                                                                          | The Vitest project. Absent for the root project without a name. An unnamed entry of `projects` gets its index, such as `3`.                                            |
| `vitest.module.passed_test_count`, `vitest.module.failed_test_count`, `vitest.module.skipped_test_count`                                       | Test counts. Skipped tests don't get spans.                                                                                                                            |
| `vitest.module.collect_duration`, `vitest.module.setup_duration`, `vitest.module.environment_setup_duration`, `vitest.module.prepare_duration` | Seconds spent importing the module, importing setup files, starting the environment, and preparing the runner.                                                         |
| `vitest.module.execution_duration`                                                                                                             | Seconds spent running the module's hooks and tests, including `beforeAll` and `afterAll`.                                                                              |
| `error.type`                                                                                                                                   | The class of the first import or hook error, such as `SyntaxError`, or `test_failure` when tests failed without a module or suite error.                               |

A failed module's status message is its first module or suite error's message. If the module has no such error, the message reports the number of failed tests, such as `1 failed test`. Each module or suite error becomes an `exception` event on the module span.

**Test spans** are named after the test's full name, with suite names joined by `>`, such as `math > adds`. They cover each test that passed or failed, including its retries.

| Attribute                                                  | Value                                                                        |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `test.case.name`                                           | The module path and the full name, such as `src/math.test.ts > math > adds`. |
| `test.case.result.status`                                  | `pass` or `fail`.                                                            |
| `test.suite.name`, `code.file.path`, `vitest.project.name` | As on the module span.                                                       |
| `code.line.number`, `code.column.number`                   | The test's location. Present when Vitest runs with `includeTaskLocation`.    |
| `vitest.test.retry_count`                                  | Number of retries. Present when the test was retried.                        |
| `vitest.test.repeat_count`                                 | Number of repeats. Present when the test repeated.                           |
| `vitest.test.flaky`                                        | `true` when the test passed after a retry, else `false`.                     |
| `vitest.test.slow`                                         | `true` when the test took longer than `slowTestThreshold`, else `false`.     |
| `vitest.test.tags`                                         | The test's tags. Present when the test has tags, on Vitest 4.1 and later.    |
| `error.type`                                               | The class of the first error, such as `AssertionError`.                      |

## Typecheck and benchmark modes

- **Typecheck mode.** Vitest reports type tests without timing. The run span counts them, and type-test modules get no module span, no test spans, and no `vitest.module.duration` or `vitest.test.duration` points.
- **Benchmark mode** (`vitest bench` on Vitest 4). Benchmark modules get module spans and `vitest.module.duration` points. Vitest reports benchmarks without a wall-clock start time, so the run and module spans count them and they get no test spans or `vitest.test.duration` points.

## Interrupted runs

`--bail` and a cancel in watch mode, such as Ctrl-C, end the run with `vitest.run.result` `interrupted` and export it in full. SIGINT or SIGTERM during `vitest run`, including Ctrl-C in a terminal and the cancellation of a CI job, exits Vitest before the run ends. Such a run has no run span and no metrics; module spans exported before the signal have no parent span.

## Metrics

All three metrics are histograms in seconds, with delta temporality. Semantic conventions define no test metrics, so the names use the `vitest.` namespace.

| Metric                   | Attributes                                                          | Records                                                                       |
| ------------------------ | ------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `vitest.test.duration`   | `test.case.result.status`, `test.suite.name`, `vitest.project.name` | Each test that passed or failed.                                              |
| `vitest.module.duration` | `test.suite.run.status`, `test.suite.name`, `vitest.project.name`   | Each test module, from the start of its setup phases to its last test result. |
| `vitest.run.duration`    | `vitest.run.result`                                                 | Each run.                                                                     |

The histograms record counts and durations without individual test names. Test spans carry each name.

`vitest.test.duration` and `vitest.module.duration` have one series per module, status and project. The OpenTelemetry SDK keeps at most 2,000 series per histogram in each export. Further series land in one series with the attribute `otel.metric.overflow` `true`, so a run with about 2,000 modules, or 1,000 modules with both passed and failed tests, loses the module attribution of some points.

## Privacy

These attributes carry local paths, host identity, or names chosen by people:

| Attribute                                                 | Carries                                                                              |
| --------------------------------------------------------- | ------------------------------------------------------------------------------------ |
| `vitest.root` (resource)                                  | The absolute path of the Vitest root, which often contains the user name.            |
| `code.file.path` (module and test spans)                  | The absolute module path.                                                            |
| `exception.stacktrace`, `exception.message` (span events) | Absolute paths in stack traces and import errors, and values from failed assertions. |
| `host.name`, `host.id` (resource)                         | The host name and the machine ID.                                                    |
| `vcs.ref.head.name` (resource)                            | The branch name.                                                                     |
| `vcs.repository.url.full`, `vcs.owner.name` (resource)    | The `origin` remote, without credentials.                                            |

`OTEL_RESOURCE_ATTRIBUTES` overrides resource attributes, for example `host.name=ci,host.id=ci,vitest.root=repo`. It can't override span attributes or events. `OTEL_ATTRIBUTE_VALUE_LENGTH_LIMIT` truncates span attribute values, including `code.file.path`. Metrics include module paths relative to the Vitest root.
