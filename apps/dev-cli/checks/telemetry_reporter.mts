/** Reporter that exports test runs to OpenTelemetry. */
const TELEMETRY_REPORTER = '@noemata/vitest-instrumentation';

/**
 * Adds the telemetry reporter when command-line arguments select reporters,
 * replacing the reporters configured in Vitest.
 */
export function withTelemetryReporter(args: readonly string[]): string[] {
  const choosesReporters = args.some(
    (arg) => arg === '--reporter' || arg.startsWith('--reporter='),
  );
  return choosesReporters ? [...args, `--reporter=${TELEMETRY_REPORTER}`] : [...args];
}
