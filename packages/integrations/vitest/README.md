# Vitest

The `@vitest` pages show test runs exported by the
[`@noemata/vitest-instrumentation`](../../instrumentations/vitest/README.md)
reporter. Add the reporter to each repository's Vitest config. It sends spans
and histograms with `service.name` `vitest` to the shared OTLP receiver, so the
integration needs no collector configuration.

The probe always reports the integration as available. Whether a repository
reports test runs depends on its Vitest config, which the probe can't see.

See `frames/README.md` for the pack's views and pages. The reporter README lists
the spans, attributes, and metrics it exports.
