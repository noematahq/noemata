# Vitest — data reference

This pack reads the test runs that the `@noemata/vitest-instrumentation`
reporter exports over OTLP. The reporter's README is the specification of every
span, attribute, and metric. This document covers the views, the pages built
on them, and the facts about the data that change how to query it.

## Sources

| Source     | Physical table           | Discriminator                                                   |
| ---------- | ------------------------ | --------------------------------------------------------------- |
| Spans      | `otel_traces`            | `ServiceName = 'vitest'`                                        |
| Histograms | `otel_metrics_histogram` | `ServiceName = 'vitest' AND AggregationTemporality = 1` (delta) |

`otel_traces` sorts by `(ServiceName, SpanName, Timestamp)`, so the `runs`
table (`SpanName = 'vitest run'`) reads only run spans. Module and test spans
are named after module paths and test names, so `modules` and `tests` filter on
a span attribute key within the `vitest` service.

Resource attributes on every span and metric point: `service.version` (Vitest
version), `vcs.ref.head.{name,revision,type}`, `vcs.repository.{name,url.full}`,
`vcs.owner.name`, `vcs.provider.name`, `vitest.vcs.default_branch` (the
`origin` remote's default branch from `origin/HEAD`), `vitest.root`,
`vitest.watch`, and the `host.*` and `os.*` attributes. A run outside a git repository carries no
`vcs.*` attributes.

## Span tree

- **Run** — `SpanName = 'vitest run'`, one per run; watch mode starts one per
  rerun. Each run is the root span of its own trace (`ParentSpanId` is empty).
  When `TRACEPARENT` is set, the run span carries one span link to the span in
  `TRACEPARENT`: `Links.TraceId[1]` and `Links.SpanId[1]`, exposed as
  `LinkedTraceId` and `LinkedSpanId` (empty without a link). Under Claude Code
  the linked span is the `claude_code.tool.execution` span of the Bash tool
  call that ran Vitest. The `@opentelemetry/traces/{TraceId}` page lists the
  first 2,000 spans of a trace, so it shows the first 2,000 module and test
  spans of a full run.
- **Module** — one span per test module, child of the run span
  (`ParentSpanId` = the run's `SpanId`). Carries `test.suite.run.status`.
- **Test** — one span per test that passed or failed, child of its module span.
  Carries `test.case.result.status`. A test reaches its run only through its
  module (`ModuleSpanId IN (SELECT SpanId FROM modules WHERE RunId = …)`); bound
  both levels by `TraceId` so the bloom filter index prunes the scan.

A full run has one span per module and one per executed test. A suite of 10,000
tests produces about 10,000 test spans, plus one module span per module. Type
tests, which Vitest runs in typecheck mode, count toward the run's passed tests
but have no timing, so they produce no module or test spans and no
`vitest.module.duration` or `vitest.test.duration` points.
Skipped and todo tests never get spans.

Tables, test counts, and rules identify tests by `TestName` and `ProjectLabel`.
`TestName` contains the module path and full test name; `ProjectLabel` separates
the same module across Vitest projects. Module tables and rules use
`ModulePath` and `ProjectLabel`. Tests in one module and project can still share
a full name, so those tests merge and their run counts can exceed the number of
runs.

## Timing

- A module span's duration is the sum of the four setup phases
  (`vitest.module.collect_duration`, `setup_duration`,
  `environment_setup_duration`, `prepare_duration`) and
  `vitest.module.execution_duration`, the time Vitest reports for running the
  module's tests and hooks, including `beforeAll` and `afterAll`.
  `ModuleTestsMs` ("Tests and hooks") reads `execution_duration`; spans from
  reporter versions without the attribute read 0.
- A module whose import throws has `test.suite.run.status = failure`, the
  error's class in `error.type` (such as `SyntaxError`), the error message
  as the status message, `collect_duration = 0`, and no test spans. A module
  whose `beforeAll` or `afterAll` throws, at module or `describe` level, has
  the hook error's class in `error.type` and the hook error's message as the
  status message. `IsModuleError` selects both: failed with an `error.type`
  other than `test_failure`.
- A test span's duration covers every retry of the test.
- Modules run in parallel workers, so summed module or test time can exceed
  the run's duration.

## Results and errors

- `vitest.run.result` is `passed`, `failed`, or `interrupted`. A run with
  unhandled errors has `failed`, even when every test passed. A run's
  `error.type` is `unhandled_error` when errors occurred outside tests, even
  when tests also failed. Each unhandled error is an
  `exception` event on the run span.
- A failed test span has `StatusCode = 'Error'`, the first error's class in
  `error.type`, and the first line of its message in `StatusMessage`.
  `ErrorMessage` is that line, cut to 300 characters. The stack trace is in
  `Events.Attributes[n]['exception.stacktrace']`.
- Retries: a test that passed on its second attempt
  has `vitest.test.flaky = 'true'`, `vitest.test.retry_count = '1'`, and no
  exception event for the failed attempt. A test that failed both attempts has
  `retry_count = '1'`, `flaky = 'false'`, and one exception event per attempt.
  Without `retry` configured, Vitest never retries, so `flaky` is always
  `false` and `retry_count` is absent.
- `vitest.test.slow = 'true'` marks a test slower than `slowTestThreshold`
  (300 ms by default).

## Histograms

`vitest.test.duration`, `vitest.module.duration`, and `vitest.run.duration`
are delta histograms in seconds, with one bucket ladder each:

| Metric                   | Bounds (s)                        |
| ------------------------ | --------------------------------- |
| `vitest.test.duration`   | 0.0001, 0.00025, 0.0005, … 30, 60 |
| `vitest.module.duration` | 0.01, 0.025, 0.05, … 300, 600     |
| `vitest.run.duration`    | 1, 2.5, 5, … 1800, 3600           |

A `vitest run` process exports each series once, so the histograms use delta
temporality, while OpenTelemetry SDKs default to cumulative. The
`@vitest/views/metrics` measures declare `temporality: "delta"` and the import
filters on `AggregationTemporality = 1`.

Histogram counts and sums equal the corresponding spans. Quantiles interpolate
within buckets. Unit tests often finish below 1 ms, so the test ladder starts
at 0.1 ms. The view declares p95 readings. The module histogram's values equal
the module span duration, which includes import and setup.

Histogram attributes are `test.case.result.status`, `test.suite.name`, and
`vitest.project.name` for tests, `test.suite.run.status`, `test.suite.name`, and
`vitest.project.name` for modules, and `vitest.run.result` for runs. Individual
test names exist only on spans.

## Views

### `@vitest/views/spans`

Imports `traces` from `@opentelemetry/views/traces` with
`ServiceName = 'vitest'` and adds, on every table: `Branch`, `BranchLabel`
(`(detached)` with a revision but no branch, `(no git)` without either),
`Revision`, `ShortRevision` (10 characters), `Repository`, `RepositoryUrl`,
`DefaultBranch` (`vitest.vcs.default_branch`, else `master` on a `master`
branch and `main` otherwise), `IsDefaultBranch` (a branch equal to
`DefaultBranch`; false on a detached HEAD),
`VitestRoot`, `Checkout`, `IsWatchMode`, `VitestVersion`, `ProjectName`,
`ProjectLabel` (`(unnamed)` for the unnamed root project, whose spans have no
`vitest.project.name`; unnamed entries in `projects` use their index),
`ModulePath`, `ErrorType`, and `ErrorMessage`.
`Checkout` is the last directory of the Vitest root, which keeps runs from
separate clones or worktrees of one repository apart.

| Table     | Rows                                                     | Scalars                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `runs`    | `SpanName = 'vitest run'`                                | `RunId` (`SpanId`), `LinkedTraceId`, `LinkedSpanId`, `RunResult`, `IsFailedRun`, `IsInterruptedRun`, `Run{Module,PassedTest,FailedTest,SkippedTest}Count`; aggregates `RunCount`, `FailedRunCount`, `InterruptedRunCount`, `RunFailureRate`, `ExecutedTestCount` (passed + failed from the run spans), `RunFailedTestTotal`                                                                                                                                                                                                        |
| `modules` | `mapContains(SpanAttributes, 'test.suite.run.status')`   | `RunId` (`ParentSpanId`), `ModuleStatus`, `IsFailedModule`, `IsModuleError`, `Module{Import,Setup,Environment,Prepare,Tests,Total}Ms`, `Module{PassedTest,FailedTest,SkippedTest}Count`; aggregates `ModuleExecutionCount`, `FailedModuleCount`, `ModuleErrorCount`, `ImportP50`, `ImportMax`, `ImportTotal`, `SetupP50`, `ModuleTestsP50`, `ModuleTotalP50`, `ModuleTimeTotal`, `LastModuleError`, `LastModuleErrorType`                                                                                                          |
| `tests`   | `mapContains(SpanAttributes, 'test.case.result.status')` | `ModuleSpanId` (`ParentSpanId`), `TestName`, `TestTitle` (`SpanName`), `TestStatus`, `IsFailedTest`, `IsFlakyTest`, `IsSlowTest`, `TestRetryCount`, `IsRetriedTest`; aggregates `TestCount`, `TestExecutionCount`, `FailingTestCount`, `FlakyTestCount`, `FailureCount`, `TestFailureRate`, `FlakyPassCount`, `RetriedExecutionCount`, `RetryTotal`, `FailedAfterRetryCount`, `SlowExecutionCount`, `LatestResult`, `LastFailedAt`, `LastErrorType`, `LastErrorMessage`, `FailedBranchCount`, `FailedCheckoutCount`, `LastFlakyAt` |

`TestCount`, `FailingTestCount`, and `FlakyTestCount` count distinct
(`TestName`, `ProjectLabel`) pairs.

`DurationMs`, `DurationP50`, `DurationMax`, and `TotalDuration` come from the
traces view and read the span duration of the table's rows.

### `@vitest/views/metrics`

Imports `metrics_histogram` from `@opentelemetry/views/metrics_histogram` as
`durations`, with the same resource scalars (`Branch`, `VitestRoot`,
`Checkout`) and the point attributes `ProjectName`, `ProjectLabel`, and
`ModulePath`. Measures:

| Measure                | Kind                             | Metric                   |
| ---------------------- | -------------------------------- | ------------------------ |
| `TestDuration`         | `distribution`, delta            | `vitest.test.duration`   |
| `TestDurationP95`      | `quantile` of `TestDuration`     |                          |
| `TestObservationCount` | `observations` of `TestDuration` |                          |
| `TestTimeSecs`         | `counter` over `Sum`, delta      | `vitest.test.duration`   |
| `ModuleDuration`       | `distribution`, delta            | `vitest.module.duration` |
| `ModuleDurationP95`    | `quantile` of `ModuleDuration`   |                          |

## Pages

`@vitest` is the hub, opening on the last 24 hours with a one-day comparison.
`Branch` and `Checkout` filters apply to every section.

| Section            | Shows                                                                                                                                                                                                                                                                                                                                                                                                 |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `@vitest/runs`     | The alerts and changes of the pack's rules on one rail; runs, failed runs, tests run, and failing tests with sparklines; run durations as dots on a log scale colored by result; recent runs. A run row opens a drawer with the run's details, failed tests, module errors, and 10 slowest modules; a modified click opens the run's trace. Started from links to the trace of the run's linked span. |
| `@vitest/failures` | Failed test results over time; failing tests ranked by failures with project, run count, latest result, last error, and branch count, each opening its recent runs and the newest stack trace; modules that failed outside their tests, per project.                                                                                                                                                  |
| `@vitest/slow`     | Module time by phase (import, tests and hooks, environment, setup files, prepare); projects by test time from the histograms; slowest tests by median duration, per project; slowest modules by median total time with import and setup columns.                                                                                                                                                      |
| `@vitest/flaky`    | Flaky tests, retried runs, and runs that failed after retries; tests that needed a retry, per project, with flaky passes and failures after retries.                                                                                                                                                                                                                                                  |

## Detections

`detectors.workflows.json` holds four rules. Failure rules only read runs on
the default branch (`IsDefaultBranch`), because tests fail on a working branch
while someone changes the code.

| Rule                        | Reads                                                                                       | Alerts                                                                                                                                                                                                         |
| --------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `failing_on_default_branch` | `tests` on the default branch, latest result per `TestName` and `ProjectLabel` over 24 h    | Warning while a test's latest result is a failure, every 15 minutes. Resolves on a pass or after 24 h without a result.                                                                                        |
| `flaky_test`                | `tests` on every branch, `FlakyPassCount` per `TestName` and `ProjectLabel` over 24 h       | Warning while a test passed after a retry in the last 24 h, hourly. Records nothing for projects without `retry`.                                                                                              |
| `module_load_errors`        | `modules` on the default branch, latest `IsModuleError` per `ModulePath` and `ProjectLabel` | Warning while a module's latest run failed outside its tests, in its import or a `beforeAll` or `afterAll` hook, every 15 minutes. Resolves when its latest run has no such error or after 24 h without a run. |
| `import_time_step`          | `changes` on `ImportP50` per `ModulePath` and `ProjectLabel`, hourly buckets over 72 h      | Warning on an upward step to at least 1.5 times the previous median and 200 ms more. The median mixes hosts and run sizes.                                                                                     |

## Retention

The pages and rules read only what the deployment keeps in `otel_traces` and
`otel_metrics_histogram`. A window longer than the tables' TTL shows no older
Vitest data, and the 24-hour and 72-hour rule windows need at least that much
retention.

## Icon

`icon-light.svg` and `icon-dark.svg` hold the Vitest mark from [Simple Icons](https://simpleicons.org/icons/vitest), as bundled by `react-icons` 5.7.0 (`SiVitest`). Simple Icons publishes the project under [CC0 1.0](https://github.com/simple-icons/simple-icons/blob/develop/LICENSE.md) and lists no separate license or brand guidelines for this mark. The license waives no trademark rights, and the Simple Icons [disclaimer](https://github.com/simple-icons/simple-icons/blob/develop/DISCLAIMER.md) asks users to seek permission from the brand where required. The pack uses the mark only to identify the integration. The files scale the mark to 20 of 24 units and fill it with the muted text colors `#52525b` (light) and `#a1a1aa` (dark).
