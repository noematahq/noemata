import { describe, expect, it } from 'vitest';
import type { ViewDefinition } from '@noemata/frames-schema/view/view_definition.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { validateViewScalarPlaceholders } from './validate_view_scalars.ts';

/** Returns each issue's pointer and placeholder list for `view`. */
function issuesFor(view: ViewDefinition): { pointer: string; reads: string }[] {
  return validateViewScalarPlaceholders(view, testDialect).map(({ kind, pointer, message }) => {
    expect(kind).toBe('view_scalar_placeholder');
    return { pointer, reads: message.match(/reads (.*?)\. /)?.[1] ?? message };
  });
}

describe('validateViewScalarPlaceholders', () => {
  it('reports expression scalars and measure fields that read a placeholder', () => {
    const view: ViewDefinition = {
      imports: {
        '@acme/views/spans': {
          tables: ['spans'],
          with: {
            FastLoads: {
              counter: {
                value: '1',
                where: 'DurationMs <= {threshold_ms:Float64}',
                temporality: 'delta',
              },
            },
            Loads: { counter: { value: '1', temporality: 'delta' } },
          },
        },
      },
      tables: {
        runs: {
          table: {
            from: 'otel_logs',
            where: 'ServiceName = {service:String}',
            with: {
              Late: 'StartLatenessS > {lateness_s:Float64}',
              Labelled: { value: { expression: 'concat({prefix:String}, Name)' } },
              Plain: 'Name',
            },
          },
        },
        windows: {
          parameterized_table: {
            parameters: ['frames'],
            timeseries: {
              from: 'otel_metrics_gauge',
              identity: ['MetricName'],
              timestamp: 'TimeUnix',
              with: { InFrames: 'has(frames, Attributes[{key:String}])' },
            },
          },
        },
      },
    };
    expect(issuesFor(view)).toEqual([
      { pointer: '/view/tables/runs/table/with/Late', reads: '{lateness_s}' },
      { pointer: '/view/tables/runs/table/with/Labelled/value/expression', reads: '{prefix}' },
      {
        pointer: '/view/tables/windows/parameterized_table/timeseries/with/InFrames',
        reads: '{key}',
      },
      {
        pointer: '/view/imports/@acme~1views~1spans/with/FastLoads/counter/where',
        reads: '{threshold_ms}',
      },
    ]);
  });

  it('accepts placeholders in table filters', () => {
    expect(
      issuesFor({
        tables: {
          events: {
            table: {
              from: 'otel_logs',
              where: 'K8sNamespaceName = {K8sNamespaceName:String}',
              with: { IsError: "SeverityText = 'ERROR'" },
            },
          },
        },
      }),
    ).toEqual([]);
  });
});
