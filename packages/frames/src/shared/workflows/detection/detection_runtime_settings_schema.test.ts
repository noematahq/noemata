import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { detectionDefinitionSchema } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';

const validator = createValidatorFromSchema(detectionDefinitionSchema, {
  $id: 'DetectionDefinition',
});

const context = (name: string) => ({ '@expr/get_context': name });
const valid = (definition: unknown) => validator.validate(definition).valid;

describe('detectionDefinitionSchema runtime settings', () => {
  test('rejects component storage settings on changes detectors', () => {
    const changes = { from: 'traces', value: 'count()', window: '1h' };
    expect({
      ordinary: valid({ changes }),
      source_retention: valid({ changes: { ...changes, source_retention: '7d' } }),
      component_store: valid({
        changes: { ...changes, component_store: { catch_up: { max_source_range: '1h' } } },
      }),
    }).toEqual({ ordinary: true, source_retention: false, component_store: false });
  });

  test('validates curated recommendation names and identity change properties', () => {
    const threshold = { from: 'logs', value: 'count()', alert: { levels: { info: { above: 0 } } } };
    expect([
      valid({
        threshold: {
          ...threshold,
          recommend: {
            title: { literal: 'Act' },
            name: 'Upgrade SDK',
            body: { literal: 'Upgrade' },
          },
        },
      }),
      valid({
        threshold: {
          ...threshold,
          recommend: {
            title: { literal: 'Act' },
            name: { sql: 'Service' },
            body: { literal: 'Upgrade' },
          },
        },
      }),
      valid({
        appears: {
          from: 'logs',
          group_by: 'Version',
          change: { name: 'Version appeared', of: { literal: 'version' }, to: { sql: 'Version' } },
        },
      }),
      valid({ disappears: { from: 'logs', group_by: 'Version', change: { kind: 'changed' } } }),
    ]).toEqual([true, false, true, false]);
  });
  test('accepts context expressions in every runtime-resolved setting', () => {
    const definitions = {
      extract: {
        extract: { from: 'logs', limit: context('limit'), emit: { log: {} } },
      },
      threshold: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'ErrorRate',
          limit: context('evaluation_limit'),
          alert: {
            for: context('for'),
            levels: {
              info: { above: context('info_above') },
              warning: {
                enter: { above: context('warning_above') },
                leave: { below: context('warning_below') },
              },
              critical: { between: [context('band_low'), context('band_high')] },
            },
            no_data: context('no_data'),
            limit: context('alert_limit'),
            order_by: context('order_by'),
          },
        },
      },
      threshold_nested_for: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'ErrorRate',
          alert: {
            for: { up: context('for_up'), down: context('for_down') },
            levels: { warning: { outside: [context('outside_low'), context('outside_high')] } },
          },
        },
      },
      threshold_literal_for: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'ErrorRate',
          alert: {
            for: { '@expr/literal': { up: 2, down: '5m' } },
            levels: { warning: { above: 1 } },
          },
        },
      },
      threshold_recommend: {
        threshold: {
          from: 'traces',
          value: 'CpuUsage',
          alert: { levels: { info: { below: context('target') } }, for: context('for') },
          recommend: { title: { literal: 'Act' }, body: { literal: 'Reduce the CPU request.' } },
          emit: { log: {} },
        },
      },
      changes: {
        changes: {
          emit: { log: {} },
          from: 'metrics',
          value: 'avg(Value)',
          interval: context('interval'),
          window: context('window'),
          fill: context('fill'),
          kinds: context('kinds'),
          min_magnitude: context('min_magnitude'),
          min_segment_size: context('min_segment_size'),
          seasonality: context('seasonality'),
          alert: {
            levels: { warning: 'change_magnitude > 2' },
            limit: context('change_alert_limit'),
            order_by: context('change_order_by'),
          },
        },
      },
      appears: {
        appears: {
          from: 'hosts',
          group_by: 'HostName',
          remember: context('remember'),
          alert: { levels: { info: 'first_seen IS NOT NULL' } },
          recommend: { title: { literal: 'Act' }, body: { literal: 'Review this host.' } },
          emit: { log: {} },
        },
      },
      disappears: {
        disappears: {
          from: 'hosts',
          group_by: 'HostName',
          forget: context('forget'),
          alert: { levels: { info: 'misses >= 3' } },
          recommend: {
            title: { literal: 'Act' },
            body: { literal: 'Remove this host from the inventory.' },
          },
          emit: { log: {} },
        },
      },
      burn_rate: {
        burn_rate: {
          from: 'traces',
          sli: 'Availability',
          objective: context('objective'),
          window: context('slo_window'),
          alert: { levels: { info: 'budget_remaining < 0.5' } },
          recommend: { title: { literal: 'Act' }, body: { literal: 'Review the SLO objective.' } },
          emit: { log: {} },
        },
      },
    };

    expect(
      Object.fromEntries(Object.entries(definitions).map(([name, value]) => [name, valid(value)])),
    ).toEqual({
      extract: true,
      threshold: true,
      threshold_nested_for: true,
      threshold_literal_for: true,
      threshold_recommend: true,
      changes: true,
      appears: true,
      disappears: true,
      burn_rate: true,
    });
  });

  test('continues to reject invalid literal settings', () => {
    const definitions = {
      extract_limit: { extract: { from: 'logs', limit: 0, emit: { log: {} } } },
      threshold_limit: { threshold: { from: 'traces', value: 'count()', limit: 1.5 } },
      threshold_band: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { between: [1] } } },
        },
      },
      alert_for: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { for: 0, levels: { warning: { above: 1 } } },
        },
      },
      alert_directional_for: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { for: { up: 'soon' }, levels: { warning: { above: 1 } } },
        },
      },
      alert_no_data: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { above: 1 } }, no_data: 'ignore' },
        },
      },
      recommendation_missing_alert: {
        threshold: {
          from: 'traces',
          value: 'count()',
          recommend: { title: { literal: 'Act' }, body: { literal: 'Act.' } },
        },
      },
      recommendation_missing_body: {
        threshold: {
          from: 'traces',
          value: 'count()',
          alert: { levels: { info: { above: 1 } } },
          recommend: { title: { literal: 'Act' } },
          emit: { log: {} },
        },
      },
      recommendation_missing_title: {
        threshold: {
          from: 'traces',
          value: 'count()',
          alert: { levels: { info: { above: 1 } } },
          recommend: { body: { literal: 'Act.' } },
          emit: { log: {} },
        },
      },
      recommendation_computed_title: {
        threshold: {
          from: 'traces',
          value: 'count()',
          alert: { levels: { info: { above: 1 } } },
          recommend: { title: { sql: 'ServiceName' }, body: { literal: 'Act.' } },
          emit: { log: {} },
        },
      },
      recommendation_with_lifecycle_fields: {
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { above: 1 } } },
          recommend: { title: { literal: 'Act' }, when: { above: 1 }, body: { literal: 'Act.' } },
        },
      },
      changes_kinds: { changes: { from: 'metrics', value: 'avg(Value)', window: '1h', kinds: [] } },
      changes_magnitude: {
        changes: { from: 'metrics', value: 'avg(Value)', window: '1h', min_magnitude: -1 },
      },
      changes_segment: {
        changes: { from: 'metrics', value: 'avg(Value)', window: '1h', min_segment_size: 2 },
      },
      changes_seasonality: {
        changes: { from: 'metrics', value: 'avg(Value)', window: '1h', seasonality: 1 },
      },
      appears_remember: { appears: { from: 'hosts', group_by: 'HostName', remember: 0 } },
      disappears_forget: { disappears: { from: 'hosts', group_by: 'HostName', forget: 0 } },
      burn_rate_objective: {
        burn_rate: {
          emit: { log: {} },
          from: 'traces',
          sli: 'Availability',
          objective: 100,
          window: '30d',
        },
      },
    };

    expect(
      Object.fromEntries(Object.entries(definitions).map(([name, value]) => [name, valid(value)])),
    ).toEqual(
      Object.fromEntries(
        Object.keys(definitions).map((name) => [name, name === 'recommendation_missing_alert']),
      ),
    );
  });
});
