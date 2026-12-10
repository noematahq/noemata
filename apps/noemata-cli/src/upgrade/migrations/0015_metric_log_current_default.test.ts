import { expect, it } from 'vitest';
import { textContents, withHash } from '@noemata/cwd/file_system';
import { upgradeMetricLogCurrentDefault } from './0015_metric_log_current_default.ts';

const OVERRIDE = '@frames/@clickhouse/views/metrics/system_logs.resources.overrides.json';

const file = (resources: unknown, path = OVERRIDE) =>
  withHash({
    path,
    contents: {
      string: `${JSON.stringify({ $schema: '../../../.data/schemas/resources.overrides.json', resources }, null, 2)}\n`,
    },
  });

const resourcesOf = (input: ReturnType<typeof file>) =>
  (
    JSON.parse(textContents(upgradeMetricLogCurrentDefault(input).contents)) as {
      resources: unknown;
    }
  ).resources;

it('disables metric_log_current where the override enables another metric_log entry, exactly once', () => {
  const before = file({
    metric_log: { enabled: false },
    metric_log_all: { enabled: true },
    asynchronous_metric_log: { enabled: false },
  });
  const after = upgradeMetricLogCurrentDefault(before);
  expect(textContents(after.contents)).toBe(
    [
      '{',
      '  "$schema": "../../../.data/schemas/resources.overrides.json",',
      '  "resources": {',
      '    "metric_log": {',
      '      "enabled": false',
      '    },',
      '    "metric_log_all": {',
      '      "enabled": true',
      '    },',
      '    "asynchronous_metric_log": {',
      '      "enabled": false',
      '    },',
      '    "metric_log_current": {',
      '      "enabled": false',
      '    }',
      '  }',
      '}',
      '',
    ].join('\n'),
  );
  expect(upgradeMetricLogCurrentDefault(after)).toEqual(after);
});

it('keeps the selection of an override that sets enabled on some metric_log entries', () => {
  const expression = { '@expr/from_settings': { filter: { keys: ['db.clickhouse.cluster'] } } };
  expect({
    merge: resourcesOf(file({ metric_log: { enabled: true } })),
    none: resourcesOf(file({ metric_log: { enabled: false } })),
    allDisabled: resourcesOf(file({ metric_log_all: { enabled: false } })),
    currentDisabled: resourcesOf(file({ metric_log_current: { enabled: false } })),
    expression: resourcesOf(file({ metric_log_all: { enabled: expression } })),
    partial: resourcesOf(
      file({ metric_log: { enabled: true }, metric_log_current: { async: true } }),
    ),
  }).toEqual({
    merge: { metric_log: { enabled: true }, metric_log_current: { enabled: false } },
    none: { metric_log: { enabled: false }, metric_log_current: { enabled: false } },
    allDisabled: {
      metric_log_all: { enabled: false },
      metric_log: { enabled: true },
      metric_log_current: { enabled: false },
    },
    currentDisabled: { metric_log_current: { enabled: false }, metric_log: { enabled: true } },
    expression: {
      metric_log_all: { enabled: expression },
      metric_log: { enabled: true },
      metric_log_current: { enabled: false },
    },
    partial: { metric_log: { enabled: true }, metric_log_current: { async: true, enabled: false } },
  });
});

it.each([
  [
    'an override that sets metric_log_current',
    file({ metric_log: { enabled: false }, metric_log_current: { enabled: true } }),
  ],
  [
    'an override that leaves the metric_log entries alone',
    file({ asynchronous_metric_log: { enabled: false } }),
  ],
  [
    'an override that sets no enabled on a metric_log entry',
    file({ metric_log_current: { async: true } }),
  ],
  ['an override without resources', file(undefined)],
  [
    'another file',
    file(
      { metric_log: { enabled: true } },
      '@frames/@clickhouse/views/metrics/other.resources.overrides.json',
    ),
  ],
])('leaves %s unchanged', (_name, input) => {
  expect(upgradeMetricLogCurrentDefault(input)).toBe(input);
});
