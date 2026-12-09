import { describe, expect, it } from 'vitest';
import { withTelemetryReporter } from './telemetry_reporter.mts';

describe('withTelemetryReporter', () => {
  it('adds the OpenTelemetry reporter when the arguments choose reporters', () => {
    expect({
      equals: withTelemetryReporter(['--reporter=dot', 'packages/std']),
      separate: withTelemetryReporter(['--reporter', 'dot']),
      none: withTelemetryReporter(['packages/std']),
    }).toEqual({
      equals: ['--reporter=dot', 'packages/std', '--reporter=@noemata/vitest-instrumentation'],
      separate: ['--reporter', 'dot', '--reporter=@noemata/vitest-instrumentation'],
      none: ['packages/std'],
    });
  });
});
