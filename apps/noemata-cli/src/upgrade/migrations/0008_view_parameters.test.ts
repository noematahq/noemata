import { expect, it } from 'vitest';
import { textContents, withHash, type File } from '@noemata/cwd/file_system';
import { AuthoredFileError } from '../helpers/authored_file_error.ts';
import { upgradeViewParameters } from './0008_view_parameters.ts';

const file = (value: unknown, path = '@frames/services/index.frame.json') =>
  withHash({ path, contents: { string: JSON.stringify(value) } });

const parsed = (value: File) => JSON.parse(textContents(value.contents));

it('moves an import opt-out onto the tables the import lists', () => {
  const after = upgradeViewParameters(
    file({
      view: {
        imports: {
          '@core/views/detections': {
            tables: ['detections', 'alert_readings'],
            disable_auto_scope: true,
          },
          '@opentelemetry/views/combined': {},
        },
        tables: {},
      },
    }),
    15,
  );
  expect(parsed(after).view.imports).toEqual({
    '@core/views/detections': {
      tables: {
        detections: { disable_auto_scope: true },
        alert_readings: { disable_auto_scope: true },
      },
    },
    '@opentelemetry/views/combined': {},
  });
});

it('moves a view where and with onto each import and each table over a physical table', () => {
  const after = upgradeViewParameters(
    file({
      view: {
        imports: {
          '@opentelemetry/views/logs': { tables: ['logs'], where: 'IsEvent', with: { A: '1' } },
        },
        tables: {
          spans: { table: { from: 'otel_traces', where: 'IsServer' } },
          server_spans: { table: { from: 'spans', where: 'IsServer' } },
          errors: { table: { from: 'logs', where: "SeverityText = 'ERROR'" } },
          gauges: {
            timeseries: {
              from: 'otel_metrics_gauge',
              timestamp: 'TimeUnix',
              identity: ['MetricName'],
            },
          },
          joined: {
            table: { from: { query: { from: { query: { from: 'spans' } } } } },
          },
        },
        where: "ServiceName = 'web'",
        with: { Service: 'ServiceName' },
      },
    }),
    15,
  );
  expect(parsed(after).view).toEqual({
    imports: {
      '@opentelemetry/views/logs': {
        tables: ['logs'],
        where: "(ServiceName = 'web') AND (IsEvent)",
        with: { A: '1', Service: 'ServiceName' },
      },
    },
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          where: "(ServiceName = 'web') AND (IsServer)",
          with: { Service: 'ServiceName' },
        },
      },
      server_spans: { table: { from: 'spans', where: 'IsServer' } },
      errors: { table: { from: 'logs', where: "SeverityText = 'ERROR'" } },
      gauges: {
        timeseries: {
          from: 'otel_metrics_gauge',
          timestamp: 'TimeUnix',
          identity: ['MetricName'],
          where: "ServiceName = 'web'",
          with: { Service: 'ServiceName' },
        },
      },
      joined: { table: { from: { query: { from: { query: { from: 'spans' } } } } } },
    },
  });
});

it('keeps the bindings of a where written as a fragment', () => {
  const after = upgradeViewParameters(
    file({
      view: {
        imports: { logs: { tables: ['logs'] } },
        tables: {
          spans: {
            table: {
              from: 'otel_traces',
              where: { sql: 'Kind = {kind:String}', parameters: { kind: 'server' } },
            },
          },
          gauges: { table: { from: 'otel_metrics_gauge' } },
        },
        where: { sql: 'ServiceName = {service:String}', parameters: { service: 'web' } },
      },
    }),
    15,
  );
  expect(parsed(after).view).toEqual({
    imports: {
      logs: {
        tables: ['logs'],
        where: { sql: 'ServiceName = {service:String}', parameters: { service: 'web' } },
      },
    },
    tables: {
      spans: {
        table: {
          from: 'otel_traces',
          where: {
            sql: '(ServiceName = {service:String}) AND (Kind = {kind:String})',
            parameters: { kind: 'server', service: 'web' },
          },
        },
      },
      gauges: {
        table: {
          from: 'otel_metrics_gauge',
          where: { sql: 'ServiceName = {service:String}', parameters: { service: 'web' } },
        },
      },
    },
  });
});

it('leaves a frame without the old fields and a newer schema version unchanged', () => {
  const before = file({ view: { imports: { a: { tables: ['x'] } }, tables: {} } });
  expect(upgradeViewParameters(before, 15)).toBe(before);
  const old = file({ view: { tables: {}, where: '1' } });
  expect(upgradeViewParameters(old, 16)).toBe(old);
});

it('refuses the constructs that need the author’s intent', () => {
  const refused = (view: unknown) => {
    try {
      upgradeViewParameters(file({ view }), 15);
    } catch (error) {
      if (AuthoredFileError.is(error)) {
        return error.message;
      }
      throw error;
    }
    return 'accepted';
  };
  expect([
    refused({ imports: { a: { overrides: { t: { table: { where: '1' } } } } }, tables: {} }),
    refused({ imports: { a: { params: { Service: 'web' } } }, tables: {} }),
    refused({ imports: { a: { disable_auto_scope: true } }, tables: {} }),
    refused({
      tables: { t: { table: { where: { sql: 'x = {x:String}', parameters: { x: '2' } } } } },
      where: { sql: 'x = {x:String}', parameters: { x: '1' } },
    }),
    refused({ tables: { t: { table: { with: { A: '1' } } } }, with: { A: '2' } }),
    refused({
      imports: { logs: {} },
      tables: { t: { table: { from: 'otel_logs' } } },
      with: { A: '2' },
    }),
  ]).toEqual([
    expect.stringContaining('`overrides` is no longer supported'),
    expect.stringContaining('`params` is no longer supported'),
    expect.stringContaining('without listing its tables'),
    expect.stringContaining('bind `x` to different values'),
    expect.stringContaining('both define `A`'),
    expect.stringContaining('an import that omits `tables`'),
  ]);
});
