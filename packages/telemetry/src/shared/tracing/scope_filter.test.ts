import { BasicTracerProvider } from '@opentelemetry/sdk-trace-base';
import { describe, expect, it } from 'vitest';
import { TelemetryCapture } from '../capture/telemetry_capture.ts';
import { omittingScopes } from './scope_filter.ts';

describe('omittingScopes', () => {
  it('drops finished spans of the named scopes and keeps the others', () => {
    const capture = new TelemetryCapture();
    const provider = new BasicTracerProvider({
      spanProcessors: [omittingScopes(capture.spanProcessor, new Set(['auto']))],
    });
    provider.getTracer('auto').startSpan('click').end();
    provider.getTracer('app').startSpan('query').end();
    provider.getTracer('auto').startSpan('fetch').end();

    expect(capture.getSpans().map((span) => `${span.scope}:${span.name}`)).toEqual(['app:query']);
  });
});
