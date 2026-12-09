import { describe, expect, it } from 'vitest';
import { otlpMetricExporter, otlpTraceExporter } from './test_run_telemetry.ts';

describe('OTLP exporters', () => {
  it('turns a signal off when its exporter variable is none in any letter case', () => {
    const values = ['none', 'NONE', ' None ', 'otlp'];
    expect(
      Object.fromEntries(
        values.map((value) => [
          value,
          {
            traces: otlpTraceExporter({ OTEL_TRACES_EXPORTER: value }) === null,
            metrics: otlpMetricExporter({ OTEL_METRICS_EXPORTER: value }) === null,
          },
        ]),
      ),
    ).toEqual({
      none: { traces: true, metrics: true },
      NONE: { traces: true, metrics: true },
      ' None ': { traces: true, metrics: true },
      otlp: { traces: false, metrics: false },
    });
  });
});
