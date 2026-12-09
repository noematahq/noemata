import { describe, expect, test } from 'vitest';
import { createValidatorFromSchema } from '@noemata/tinyschema';
import { frameDefinitionSchema } from '@noemata/frames-schema/document/frame_definition.ts';
import type { DetectionExtract } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { WorkflowDefinition } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import {
  isStatefulWorkflow,
  normalizeWorkflowExecute,
} from '@noemata/frames-schema/workflows/workflow_definition.ts';
import { workflowsFileDefinitionSchema } from '@noemata/frames-schema/workflows/workflows_file_definition.ts';
import { TEST_NODE_HOST } from '../testing/test_node_host.ts';
import { computeWorkflowHash } from './workflow_hash.ts';
import { WorkflowNode } from './workflow_node.ts';

const fileValidator = createValidatorFromSchema(workflowsFileDefinitionSchema, {
  $id: 'WorkflowsFile',
});
const frameValidator = createValidatorFromSchema(frameDefinitionSchema, {
  $id: 'FrameDefinition',
});

function validFile(value: unknown): boolean {
  return fileValidator.validate(value).valid;
}

const scheduled: WorkflowDefinition = {
  enabled: true,
  title: 'High error rate',
  schedule: { every: '1m', delay: '30s', catch_up: { latest: {} } },
  execute: {
    steps: [
      { '@expr/literal': [{ service_name: 'checkout', value: 0.12 }] },
      { '@expr/filter': { where: 'value > 0.05' } },
      { '@expr/log': { message: 'detector evaluated', level: 'warn' } },
    ],
  },
};

describe('workflowsFileDefinitionSchema', () => {
  test('accepts a scheduled workflow with pure and effect steps', () => {
    expect(validFile({ workflows: { high_error_rate: scheduled } })).toBe(true);
  });

  test('accepts expressions in threshold comparator operands', () => {
    expect(
      validFile({
        workflows: {
          high_error_rate: {
            title: 'High error rate',
            enabled: true,
            schedule: { every: '1m' },
            execute: {
              threshold: {
                emit: { log: {} },
                from: 'traces',
                value: 'ErrorRate',
                alert: {
                  levels: {
                    warning: {
                      enter: { above: { '@expr/get_context': 'threshold' } },
                      leave: { below: { '@expr/get_context': 'recovery_threshold' } },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ).toBe(true);
  });

  test('takes version as a positive integer', () => {
    const withVersion = (version: unknown) =>
      validFile({ workflows: { w: { ...scheduled, version } } });
    expect([1, 2, 40].map(withVersion)).toEqual([true, true, true]);
    expect([0, -1, 1.5, '2'].map(withVersion)).toEqual([false, false, false, false]);
  });

  test('accepts calendar cadences', () => {
    const calendars: unknown[] = [
      { every: { day: { at: '07:00' } } },
      { every: { week: { on: 'monday', at: '07:00' } }, timezone: 'Europe/Amsterdam' },
      { every: { week: {} } },
      { every: { month: { on: 31 } }, catch_up: { backfill: { limit: 3 } } },
    ];
    const outcomes = calendars.map((schedule) =>
      validFile({ workflows: { w: { ...scheduled, schedule } } }),
    );
    expect(outcomes).toEqual([true, true, true, true]);
  });

  test('takes a fixed or spread phase', () => {
    const withPhase = (phase: unknown) =>
      validFile({ workflows: { w: { ...scheduled, schedule: { every: '1h', phase } } } });
    expect({
      'fixed at the occurrence': withPhase({ fixed: '0s' }),
      'fixed offset': withPhase({ fixed: '30s' }),
      'spread with the default span': withPhase({ spread: {} }),
      'spread with a maximum': withPhase({ spread: { max: '15m' } }),
      'negative offset': withPhase({ fixed: '-30s' }),
      'zero maximum': withPhase({ spread: { max: '0s' } }),
      'both variants': withPhase({ fixed: '0s', spread: {} }),
    }).toEqual({
      'fixed at the occurrence': true,
      'fixed offset': true,
      'spread with the default span': true,
      'spread with a maximum': true,
      'negative offset': false,
      'zero maximum': false,
      'both variants': false,
    });
  });

  test('rejects runtime-reserved workflow-state keys', () => {
    const withStep = (step: unknown) =>
      validFile({
        workflows: {
          w: { ...scheduled, execute: { steps: [{ '@expr/literal': 1 }, step] } },
        },
      });
    const outcomes = {
      'plain write': withStep({ '@expr/set_workflow_state': 'count' }),
      // Read form, in expression position (a step-position object form is
      // not a write and is rejected on shape alone).
      'plain read': withStep({
        '@expr/set_context': {
          entries: {
            seed: {
              '@expr/pipeline': {
                from: { '@expr/workflow_state': { key: 'count', defaults: 0 } },
                steps: [],
              },
            },
          },
        },
      }),
      // `noemata.*` is the runtime's own namespace — the detection machinery
      // stores its carried state there (`noemata.alert`).
      'reserved write': withStep({ '@expr/set_workflow_state': 'noemata.alert' }),
      'reserved read': withStep({
        '@expr/set_context': {
          entries: {
            seed: {
              '@expr/pipeline': {
                from: { '@expr/workflow_state': { key: 'noemata.alert', defaults: 0 } },
                steps: [],
              },
            },
          },
        },
      }),
    };
    expect(outcomes).toEqual({
      'plain write': true,
      'plain read': true,
      'reserved write': false,
      'reserved read': false,
    });
  });

  test('rejects runtime-reserved context names and sink-reserved emit attributes', () => {
    const withStep = (step: unknown) =>
      validFile({
        workflows: {
          w: { ...scheduled, execute: { steps: [{ '@expr/literal': 1 }, step] } },
        },
      });
    expect(
      withStep({
        '@expr/set_context': {
          entries: { baseline: { '@expr/pipeline': { from: { '@expr/literal': 1 }, steps: [] } } },
        },
      }),
    ).toBe(true);
    expect(
      withStep({
        '@expr/set_context': {
          entries: {
            _timerange: { '@expr/pipeline': { from: { '@expr/literal': 1 }, steps: [] } },
          },
        },
      }),
    ).toBe(false);
    expect(
      withStep({ '@expr/emit': { log: { attributes: { 'alert.kind': { literal: 'fired' } } } } }),
    ).toBe(true);
    expect(
      withStep({ '@expr/emit': { log: { attributes: { 'event.name': { literal: 'x' } } } } }),
    ).toBe(false);
    expect(
      withStep({
        '@expr/emit': { log: { attributes: { 'noemata.workflow.run_id': { literal: 'x' } } } },
      }),
    ).toBe(false);
    expect(
      withStep({
        '@expr/emit': { log: { resource_attributes: { 'telemetry.sdk.name': { literal: 'x' } } } },
      }),
    ).toBe(false);
  });

  test('checks emit severity against the enum, admitting per-row SQL only as { sql }', () => {
    const withStep = (step: unknown) =>
      validFile({
        workflows: {
          w: { ...scheduled, execute: { steps: [{ '@expr/literal': 1 }, step] } },
        },
      });
    const outcomes = {
      'enum severity': withStep({ '@expr/emit': { log: { severity: 'warn' } } }),
      'per-row severity': withStep({
        '@expr/emit': { log: { severity: { sql: "if(value > 1, 'error', 'warn')" } } },
      }),
      'row controls and value positions': withStep({
        '@expr/emit': {
          log: {
            where: 'value > 0',
            order_by: { by: { value: 'DESC' } },
            limit: 10,
            time: { sql: 'at' },
            id: { sql: 'event_key' },
            body: { literal: 'over threshold' },
            service_name: { literal: 'watchdog' },
            attributes: {
              kind: { literal: 'fired' },
              threshold: 0.05,
              provisional: true,
              svc: { sql: 'service' },
            },
          },
        },
      }),
      'multi with narrowing children': withStep({
        '@expr/emit': {
          multi: {
            where: 'value > 0',
            order_by: { by: { value: 'DESC' } },
            limit: 10,
            events: [
              { log: { event_name: 'acme.high', where: 'value > 1' } },
              { log: { event_name: 'acme.all' } },
            ],
          },
        },
      }),
      // The enum is real: a bare string outside the four values is rejected,
      // never read as SQL.
      'bare severity outside the enum': withStep({
        '@expr/emit': { log: { severity: 'warning' } },
      }),
      'empty multi': withStep({ '@expr/emit': { multi: { events: [] } } }),
      'child with row controls': withStep({
        '@expr/emit': { multi: { events: [{ log: { limit: 5 } }] } },
      }),
      'handlebars body': withStep({
        '@expr/emit': { log: { body: { handlebars: '{{service}} exceeded {{value}}' } } },
      }),
      // A bare string in a value position is invalid: a string states its
      // meaning as { literal } or { sql }.
      'bare string value': withStep({ '@expr/emit': { log: { attributes: { kind: 'fired' } } } }),
      'bare string body': withStep({ '@expr/emit': { log: { body: 'over threshold' } } }),
      // Handlebars is a body mode only.
      'handlebars attribute': withStep({
        '@expr/emit': { log: { attributes: { kind: { handlebars: '{{service}}' } } } },
      }),
      // `id` is inherently per-row: a literal would be one id for every record.
      'bare id': withStep({ '@expr/emit': { log: { id: 'event_key' } } }),
      'literal id': withStep({ '@expr/emit': { log: { id: { literal: 'one' } } } }),
    };
    expect(outcomes).toEqual({
      'enum severity': true,
      'per-row severity': true,
      'row controls and value positions': true,
      'multi with narrowing children': true,
      'bare severity outside the enum': false,
      'empty multi': false,
      'child with row controls': false,
      'handlebars body': true,
      'bare string value': false,
      'bare string body': false,
      'handlebars attribute': false,
      'bare id': false,
      'literal id': false,
    });
  });

  test('admits the metric emit kinds with bare-SQL readings and required descriptors', () => {
    const withStep = (step: unknown) =>
      validFile({
        workflows: {
          w: { ...scheduled, execute: { steps: [{ '@expr/literal': 1 }, step] } },
        },
      });
    const outcomes = {
      'standalone sum': withStep({
        '@expr/emit': {
          metric_sum: {
            name: 'acme.count',
            unit: '1',
            value: 'n',
            start_time: 'bucket_start',
            attributes: { svc: { sql: 'service' } },
          },
        },
      }),
      'gauge in multi': withStep({
        '@expr/emit': {
          multi: { events: [{ metric_gauge: { name: 'acme.reading', value: 'v' } }] },
        },
      }),
      histogram: withStep({
        '@expr/emit': { metric_histogram: { name: 'acme.latency', count: 'n', sum: 's' } },
      }),
      'sum without value': withStep({ '@expr/emit': { metric_sum: { name: 'acme.count' } } }),
      'metric without name': withStep({ '@expr/emit': { metric_gauge: { value: 'v' } } }),
      // The log fields do not exist on a metric kind.
      'severity on a metric': withStep({
        '@expr/emit': { metric_gauge: { name: 'acme.reading', value: 'v', severity: 'warn' } },
      }),
      // A metric reading is inherently per-row SQL — bare text, never a wrapper.
      'wrapped value': withStep({
        '@expr/emit': { metric_gauge: { name: 'acme.reading', value: { sql: 'v' } } },
      }),
      // OTel instrument naming: alphabetic first character, ≤255 characters.
      'name with a leading digit': withStep({
        '@expr/emit': { metric_gauge: { name: '2fast', value: 'v' } },
      }),
      'name with a space': withStep({
        '@expr/emit': { metric_gauge: { name: 'acme reading', value: 'v' } },
      }),
      'overlong name': withStep({
        '@expr/emit': { metric_gauge: { name: `a${'b'.repeat(255)}`, value: 'v' } },
      }),
    };
    expect(outcomes).toEqual({
      'standalone sum': true,
      'gauge in multi': true,
      histogram: true,
      'sum without value': false,
      'metric without name': false,
      'severity on a metric': false,
      'wrapped value': false,
      'name with a leading digit': false,
      'name with a space': false,
      'overlong name': false,
    });
  });

  test('takes execute: { detect } with the extract variant', () => {
    const withDetect = (detect: unknown) =>
      validFile({ workflows: { w: { ...scheduled, execute: { detect } } } });
    const extract = {
      from: 'logs',
      where: 'SeverityLevel >= 13',
      select: ['_ts', 'Body', 'SeverityLevel'],
      limit: 100,
      alert: { levels: { critical: 'SeverityLevel >= 17', warning: 'SeverityLevel >= 13' } },
      emit: { log: {} },
      attributes: {
        'subject.type': { literal: 'kubernetes.resource' },
        'subject.k8s.namespace.name': { sql: 'K8sNamespaceName' },
      },
    };
    const outcomes = {
      'full extract': withDetect({ extract }),
      'minimal extract': withDetect({ extract: { from: 'logs', emit: { log: {} } } }),
      'structured source': withDetect({
        extract: { from: { from: 'otel_logs', where: "ScopeName = 'app'" }, emit: { log: {} } },
      }),
      // `emit` is required: an extract's records are its entire output.
      'extract without emit': withDetect({ extract: { from: 'logs' } }),
      'unknown variant': withDetect({ anomaly: { from: 'logs', value: 'count()' } }),
      'two variant keys': withDetect({
        extract: { from: 'logs', emit: { log: {} } },
        threshold: {},
      }),
      'empty levels': withDetect({
        extract: { from: 'logs', alert: { levels: {} }, emit: { log: {} } },
      }),
      // Classification levels are bare predicates — no enter/leave hysteresis
      // on a stateless per-row verdict.
      'transition-object level': withDetect({
        extract: {
          from: 'logs',
          alert: { levels: { critical: { enter: 'SeverityLevel >= 17' } } },
          emit: { log: {} },
        },
      }),
      // Detection attribute values follow the emit value model.
      'bare string attribute': withDetect({
        extract: { from: 'logs', emit: { log: {} }, attributes: { 'subject.type': 'service' } },
      }),
      'reserved attribute name': withDetect({
        extract: {
          from: 'logs',
          emit: { log: {} },
          attributes: { 'noemata.event.id': { literal: 'x' } },
        },
      }),
    };
    expect(outcomes).toEqual({
      'full extract': true,
      'minimal extract': true,
      'structured source': true,
      'extract without emit': true,
      'unknown variant': false,
      'two variant keys': false,
      'empty levels': false,
      'transition-object level': false,
      'bare string attribute': false,
      'reserved attribute name': false,
    });
  });

  test('takes execute: { detect } with the threshold variant', () => {
    const withDetect = (detect: unknown) =>
      validFile({ workflows: { w: { ...scheduled, execute: { detect } } } });
    const outcomes = {
      'full threshold': withDetect({
        threshold: {
          from: 'traces',
          group_by: 'ServiceName',
          value: 'EntryErrorRate',
          require: 'EntryRequestCount >= 20',
          order_by: { by: { EntryErrorRate: 'DESC' } },
          limit: 500,
          alert: {
            for: { up: 2, down: '10m' },
            levels: {
              warning: { enter: { above: 0.05 }, leave: { below: 0.03 } },
              critical: { above: 0.2 },
            },
            no_data: 'hold',
            limit: 100,
            body: { literal: 'error rate over threshold' },
          },
          attributes: { 'subject.type': { literal: 'service' } },
          emit: { log: {} },
        },
      }),
      'minimal threshold': withDetect({ threshold: { from: 'traces', value: 'count()' } }),
      'band comparators': withDetect({
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'avg(Duration)',
          alert: {
            levels: { warning: { between: [1, 2] }, critical: { outside: [0, 5] } },
          },
        },
      }),
      'threshold without value': withDetect({ threshold: { from: 'traces' } }),
      // Threshold levels are comparators, never predicate text.
      'predicate level': withDetect({
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: 'x > 1' } },
        },
      }),
      'malformed band': withDetect({
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { between: [1] } } },
        },
      }),
      'empty levels': withDetect({
        threshold: { emit: { log: {} }, from: 'traces', value: 'count()', alert: { levels: {} } },
      }),
      'unknown alert key': withDetect({
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { above: 1 } }, keep_firing_for: '5m' },
        },
      }),
      // Extract's row-shape keys do not exist on threshold.
      'select on threshold': withDetect({
        threshold: { from: 'traces', value: 'count()', select: ['ServiceName'] },
      }),
      // The ranking runs as a window's ORDER BY, which has no ALL form.
      'order_by all': withDetect({
        threshold: {
          emit: { log: {} },
          from: 'traces',
          value: 'count()',
          alert: { levels: { warning: { above: 1 } }, limit: 5, order_by: { all: {} } },
        },
      }),
    };
    expect(outcomes).toEqual({
      'full threshold': true,
      'minimal threshold': true,
      'band comparators': true,
      'threshold without value': false,
      'predicate level': false,
      'malformed band': false,
      'empty levels': false,
      'unknown alert key': false,
      'select on threshold': false,
      'order_by all': false,
    });
  });

  test('takes execute: { detect } with the identity variants', () => {
    const withDetect = (detect: unknown) =>
      validFile({ workflows: { w: { ...scheduled, execute: { detect } } } });
    const outcomes = {
      'full appears': withDetect({
        appears: {
          from: 'hostmetrics',
          where: "HostName != ''",
          group_by: ['HostName'],
          remember: '30m',
          alert: { for: 2, levels: { info: '1' } },
          attributes: { 'subject.type': { literal: 'host' } },
          emit: { log: {} },
        },
      }),
      'minimal disappears': withDetect({
        disappears: { from: 'hostmetrics', group_by: 'HostName' },
      }),
      'occurrence horizons': withDetect({
        appears: { from: 'hostmetrics', group_by: 'HostName', remember: 10 },
      }),
      'predicate levels': withDetect({
        disappears: {
          emit: { log: {} },
          from: 'hostmetrics',
          group_by: 'HostName',
          forget: '7d',
          alert: { for: 3, levels: { warning: 'misses >= 3', critical: 'misses >= 10' } },
        },
      }),
      // The identity is the mechanism: group_by is required, with at least one dimension.
      'appears without group_by': withDetect({ appears: { from: 'hostmetrics' } }),
      'disappears with an empty group_by': withDetect({
        disappears: { from: 'hostmetrics', group_by: [] },
      }),
      // Comparator levels belong to threshold, not the identity variants.
      'comparator level': withDetect({
        disappears: {
          emit: { log: {} },
          from: 'hostmetrics',
          group_by: 'HostName',
          alert: { levels: { warning: { above: 3 } } },
        },
      }),
      // A truncated sighting set reads as absence, so the schema has no limit.
      'limit on disappears': withDetect({
        disappears: { from: 'hostmetrics', group_by: 'HostName', limit: 10 },
      }),
      'forget on appears': withDetect({
        appears: { from: 'hostmetrics', group_by: 'HostName', forget: '7d' },
      }),
      'zero remember': withDetect({
        appears: { from: 'hostmetrics', group_by: 'HostName', remember: 0 },
      }),
    };
    expect(outcomes).toEqual({
      'full appears': true,
      'minimal disappears': true,
      'occurrence horizons': true,
      'predicate levels': true,
      'appears without group_by': false,
      'disappears with an empty group_by': false,
      'comparator level': false,
      'limit on disappears': false,
      'forget on appears': false,
      'zero remember': false,
    });
  });

  test('takes the variant sugar: execute: { extract } for execute: { detect: { extract } }', () => {
    const withExecute = (execute: unknown) =>
      validFile({ workflows: { w: { ...scheduled, execute } } });
    const extract: DetectionExtract = { from: 'logs', emit: { log: {} } };
    const outcomes = {
      sugar: withExecute({ extract }),
      'threshold sugar': withExecute({ threshold: { from: 'traces', value: 'count()' } }),
      'sugar beside detect': withExecute({ extract, detect: { extract } }),
      'sugar beside steps': withExecute({ extract, steps: [{ '@expr/literal': 1 }] }),
    };
    expect(outcomes).toEqual({
      sugar: true,
      'threshold sugar': true,
      'sugar beside detect': false,
      'sugar beside steps': false,
    });
    // Both spellings normalize to — and hash as — the same detection.
    const normalized = normalizeWorkflowExecute({ extract });
    expect(normalized).toEqual({ detect: { extract } });
    if (!('detect' in normalized)) {
      throw new Error('expected the sugar to normalize to detect');
    }
    expect(
      computeWorkflowHash({
        execute: { detect: normalized.detect },
        schedule: false,
      }),
    ).toBe(computeWorkflowHash({ execute: { detect: { extract } }, schedule: false }));
    expect(normalizeWorkflowExecute({ threshold: { from: 'traces', value: 'count()' } })).toEqual({
      detect: { threshold: { from: 'traces', value: 'count()' } },
    });
    expect(
      normalizeWorkflowExecute({ appears: { from: 'hostmetrics', group_by: 'HostName' } }),
    ).toEqual({ detect: { appears: { from: 'hostmetrics', group_by: 'HostName' } } });
    expect(
      normalizeWorkflowExecute({ disappears: { from: 'hostmetrics', group_by: 'HostName' } }),
    ).toEqual({ detect: { disappears: { from: 'hostmetrics', group_by: 'HostName' } } });
  });

  test('accepts an unscheduled, single-step, disabled workflow', () => {
    expect(
      validFile({
        workflows: {
          snapshot: {
            title: 'Snapshot',
            enabled: false,
            schedule: false,
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    ).toBe(true);
  });

  test('accepts a workflow execution timeout', () => {
    expect(
      validFile({
        workflows: {
          snapshot: {
            title: 'Snapshot',
            enabled: true,
            schedule: { every: '15m' },
            timeout: '2m',
            execute: { steps: [{ '@expr/literal': 1 }] },
          },
        },
      }),
    ).toBe(true);
  });

  test('rejects the invalid shapes, each for its own reason', () => {
    const rejected: Record<string, unknown> = {
      'effect operator in head position': {
        workflows: {
          w: { ...scheduled, execute: { steps: [{ '@expr/log': {} }] } },
        },
      },
      'workflow name not matching NODE_ID_PATTERN': {
        workflows: { '9bad name': scheduled },
      },
      'duration without a valid unit': {
        workflows: { w: { ...scheduled, schedule: { every: '90x' } } },
      },
      'zero-count duration': {
        workflows: { w: { ...scheduled, schedule: { every: '0s' } } },
      },
      'timeout without a valid unit': {
        workflows: { w: { ...scheduled, timeout: '90x' } },
      },
      'schedule: true (only false or options)': {
        workflows: { w: { ...scheduled, schedule: true } },
      },
      'calendar time out of range': {
        workflows: { w: { ...scheduled, schedule: { every: { day: { at: '25:00' } } } } },
      },
      'unknown weekday': {
        workflows: { w: { ...scheduled, schedule: { every: { week: { on: 'mondays' } } } } },
      },
      'month day zero': {
        workflows: { w: { ...scheduled, schedule: { every: { month: { on: 0 } } } } },
      },
      'calendar with two unit keys': {
        workflows: { w: { ...scheduled, schedule: { every: { day: {}, week: {} } } } },
      },
      'empty every object': {
        workflows: { w: { ...scheduled, schedule: { every: {} } } },
      },
      'missing schedule key': {
        workflows: {
          w: { title: 'No schedule', execute: { steps: [{ '@expr/literal': 1 }] } },
        },
      },
      'backfill limit below one': {
        workflows: {
          w: {
            ...scheduled,
            schedule: { every: '1m', catch_up: { backfill: { limit: 0 } } },
          },
        },
      },
      'unknown effect prop': {
        workflows: {
          w: {
            ...scheduled,
            execute: { steps: [{ '@expr/literal': 1 }, { '@expr/log': { retries: 3 } }] },
          },
        },
      },
      'empty steps': {
        workflows: { w: { ...scheduled, execute: { steps: [] } } },
      },
      'unknown execute variant beside steps': {
        workflows: {
          w: {
            ...scheduled,
            execute: {
              steps: [{ '@expr/literal': 1 }],
              alert: { threshold: {} },
            },
          },
        },
      },
    };
    const outcomes = Object.fromEntries(
      Object.entries(rejected).map(([reason, value]) => [reason, validFile(value)]),
    );
    expect(outcomes).toEqual(
      Object.fromEntries(Object.keys(rejected).map((reason) => [reason, false])),
    );
  });
  test('takes execute: { detect } with the burn_rate variant', () => {
    const withDetect = (detect: unknown) =>
      validFile({ workflows: { w: { ...scheduled, execute: { detect } } } });
    const base = {
      from: 'traces',
      sli: 'Availability',
      objective: 99.9,
      window: '30d',
    };
    const outcomes = {
      minimal: withDetect({ burn_rate: base }),
      'full burn_rate': withDetect({
        burn_rate: {
          ...base,
          where: "ServiceName != ''",
          group_by: 'ServiceName',
          alert: { levels: { warning: 'budget_remaining < 0.5' } },
          attributes: { 'subject.type': { literal: 'service' } },
          emit: { log: {} },
        },
      }),
      'missing objective': withDetect({
        burn_rate: {
          emit: { log: {} },
          from: base.from,
          sli: base.sli,
          window: base.window,
        },
      }),
      'missing window': withDetect({
        burn_rate: {
          emit: { log: {} },
          from: base.from,
          sli: base.sli,
          objective: 99.9,
        },
      }),
      'missing sli': withDetect({
        burn_rate: {
          emit: { log: {} },
          from: base.from,
          objective: 99.9,
          window: base.window,
        },
      }),
      // Comparator levels belong to threshold; burn_rate levels are predicates.
      'legacy counts': withDetect({
        burn_rate: { ...base, bad: 'countIf(IsError)', total: 'count()' },
      }),
      'component store': withDetect({
        burn_rate: { ...base, source_retention: '7d', component_store: {} },
      }),
      'query source': withDetect({
        burn_rate: { ...base, from: { '@expr/query': 'SELECT * FROM traces' } },
      }),
      'comparator level': withDetect({
        burn_rate: { ...base, alert: { levels: { warning: { above: 3 } } } },
      }),
      // A per-window top-k would select different instance sets per window.
      order_by: withDetect({ burn_rate: { ...base, order_by: { ServiceName: 'ASC' } } }),
      limit: withDetect({ burn_rate: { ...base, limit: 10 } }),
      'top-level sugar': validFile({
        workflows: { w: { ...scheduled, execute: { burn_rate: base } } },
      }),
    };
    expect(outcomes).toEqual({
      minimal: true,
      'full burn_rate': true,
      'missing objective': false,
      'missing window': false,
      'missing sli': false,
      'legacy counts': false,
      'component store': false,
      'query source': false,
      'comparator level': false,
      order_by: false,
      limit: false,
      'top-level sugar': true,
    });
  });
});

describe('frameDefinitionSchema with workflows', () => {
  const frame = {
    view: { tables: {} },
  };

  test('rejects a frame-local workflows map', () => {
    expect(
      frameValidator.validate({ ...frame, workflows: { high_error_rate: scheduled } }).valid,
    ).toBe(false);
  });

  test('rejects templates in frame files', () => {
    expect(frameValidator.validate({ ...frame, templates: { expressions: {} } }).valid).toBe(false);
  });
});

describe('isStatefulWorkflow', () => {
  test('a burn_rate detection is stateful: omitted alert is the default lattice machine', () => {
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: {
          burn_rate: {
            emit: { log: {} },
            from: 'traces',
            sli: 'Availability',
            objective: 99.9,
            window: '30d',
          },
        },
      }),
    ).toBe(true);
  });

  test('an extract detection is stateless, in either spelling', () => {
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { detect: { extract: { from: 'logs', emit: { log: {} } } } },
      }),
    ).toBe(false);
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { extract: { from: 'logs', emit: { log: {} } } },
      }),
    ).toBe(false);
  });

  test('a threshold detection is stateful iff it carries an alert or recommendation block', () => {
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: {
          threshold: {
            emit: { log: {} },
            from: 'traces',
            value: 'count()',
            alert: { levels: { warning: { above: 10 } } },
          },
        },
      }),
    ).toBe(true);
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { threshold: { from: 'traces', value: 'count()', emit: { log: {} } } },
      }),
    ).toBe(false);
  });

  test('threshold recommendations carry state in both execution spellings', () => {
    const threshold = {
      from: 'traces',
      value: 'count()',
      alert: { levels: { info: { above: 10 } }, for: 7 },
      recommend: { title: { literal: 'Investigate' }, body: { literal: 'Investigate' } },
      emit: { log: {} },
    };
    expect([
      isStatefulWorkflow({ ...scheduled, execute: { threshold } }),
      isStatefulWorkflow({ ...scheduled, execute: { detect: { threshold } } }),
    ]).toEqual([true, true]);
  });

  test('an identity detection is always stateful — the seen set carries', () => {
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { appears: { from: 'hostmetrics', group_by: 'HostName' } },
      }),
    ).toBe(true);
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { detect: { disappears: { from: 'hostmetrics', group_by: 'HostName' } } },
      }),
    ).toBe(true);
  });

  test('a pipeline is stateful iff a step touches workflow state', () => {
    expect(isStatefulWorkflow(scheduled)).toBe(false);
    // A write, a read, and a read nested inside another expression all count.
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: { steps: [{ '@expr/literal': 1 }, { '@expr/set_workflow_state': 'count' }] },
      }),
    ).toBe(true);
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: {
          steps: [{ '@expr/workflow_state': { key: 'count', defaults: 0 } }],
        },
      }),
    ).toBe(true);
    expect(
      isStatefulWorkflow({
        ...scheduled,
        execute: {
          steps: [
            {
              '@expr/case': {
                cases: [{ when: 'true', then: { '@expr/workflow_state': { key: 'k' } } }],
              },
            },
          ],
        },
      } as unknown as WorkflowDefinition),
    ).toBe(true);
  });

  test('a definition node reports the same statefulness', () => {
    const source = { ref: '@frames/test.workflows.json#test', contextDocuments: [] };
    expect(WorkflowNode.of(scheduled, source, TEST_NODE_HOST).source.stateful).toBe(false);
    expect(
      WorkflowNode.of(
        {
          ...scheduled,
          execute: { steps: [{ '@expr/literal': 1 }, { '@expr/set_workflow_state': 'count' }] },
        },
        source,
        TEST_NODE_HOST,
      ).source.stateful,
    ).toBe(true);
  });
});
