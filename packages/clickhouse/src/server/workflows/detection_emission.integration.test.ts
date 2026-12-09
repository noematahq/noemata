import { afterAll, beforeAll, expect, it } from 'vitest';
import { VALUE_CHANGE_COLUMNS } from '@noemata/frames/shared/workflows/detection/value_change_state.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import type { DetectionThreshold } from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import { playOccurrences } from './detection_scenario.ts';

let ctx: FramesIntegrationContext;
beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});
afterAll(async () => {
  await ctx.dispose();
});

function play(detection: DetectionThreshold, counts: readonly number[]) {
  return playOccurrences({
    ctx,
    name: 'emission',
    execute: { threshold: detection },
    script: counts,
    spans: (count, window) =>
      Array.from({ length: count }, (_, index) => ({
        service: 'checkout',
        name: `op-${index}`,
        kind: 'server' as const,
        status: 'ok' as const,
        startMs: Date.parse(window.from) + index * 1000,
        durationMs: 5,
      })),
  });
}
const base = { from: 'traces', group_by: 'ServiceName', value: 'count()' } as const;

it('emits transition events and one stable alert series through escalation and missing-data resolution', async () => {
  const played = await play(
    { ...base, alert: { levels: { warning: { above: 1 }, critical: { above: 3 } } } },
    [1, 2, 2, 4, 2, 0, 0],
  );
  expect(
    played.records.map((rows) =>
      rows.map((row) => ({
        name: row.eventName,
        transition: row.attributes['noemata.alert.transition'],
        level: row.attributes['noemata.alert.level'],
        previous: row.attributes['noemata.alert.previous_level'],
        severity: row.severity,
      })),
    ),
  ).toEqual([
    [],
    [
      {
        name: 'noemata.detection.threshold',
        transition: 'fired',
        level: 'warning',
        previous: undefined,
        severity: 'warn',
      },
    ],
    [],
    [
      {
        name: 'noemata.detection.threshold',
        transition: 'escalated',
        level: 'critical',
        previous: 'warning',
        severity: 'error',
      },
    ],
    [
      {
        name: 'noemata.detection.threshold',
        transition: 'de-escalated',
        level: 'warning',
        previous: 'critical',
        severity: 'warn',
      },
    ],
    [
      {
        name: 'noemata.detection.threshold',
        transition: 'resolved',
        level: undefined,
        previous: 'warning',
        severity: 'info',
      },
    ],
    [],
  ]);
  const alert = played.metrics.map((rows) =>
    rows.filter((row) => row.name === 'noemata.alert.level'),
  );
  expect(
    alert.map((rows) => rows.map((row) => (row.signal === 'metric_gauge' ? row.value : null))),
  ).toEqual([[], [2], [2], [3], [2], [0], []]);
  // A level change starts a new series: `noemata.alert.level_since` restarts with it.
  const series = [...new Set(alert.flat().map((row) => JSON.stringify(row.attributes)))];
  expect(
    alert.map((rows) => rows.map((row) => series.indexOf(JSON.stringify(row.attributes)))),
  ).toEqual([[], [0], [0], [1], [2], [3], []]);
  expect(
    played.metrics.map((rows) =>
      rows
        .filter((row) => row.name === 'noemata.threshold.value')
        .map((row) => (row.signal === 'metric_gauge' ? row.value : null)),
    ),
  ).toEqual([[1], [2], [2], [4], [2], [], []]);
  expect(
    alert.map((rows) =>
      rows.map((row) =>
        Object.keys(row.attributes).filter(
          (name) => name.startsWith('noemata.alert.') || name.startsWith('noemata.recommendation.'),
        ),
      ),
    ),
  ).toEqual([
    [],
    [['noemata.alert.fired_at', 'noemata.alert.level_since']],
    [['noemata.alert.fired_at', 'noemata.alert.level_since']],
    [['noemata.alert.fired_at', 'noemata.alert.level_since']],
    [['noemata.alert.fired_at', 'noemata.alert.level_since']],
    [['noemata.alert.fired_at', 'noemata.alert.level_since']],
    [],
  ]);
  expect(new Set(alert.flat().map((row) => row.attributes['noemata.alert.fired_at'])).size).toBe(1);
  expect(alert.flat()[0]?.attributes['noemata.alert.fired_at']).toMatch(/^\d{4}-\d{2}-\d{2}T/);
});

it.each(['0', 'NULL', 'value > 1'])(
  'conditionally enriches unalerted events without dropping rows (%s)',
  async (where) => {
    const played = await play(
      {
        ...base,
        attributes: { owner: { literal: 'detector' } },
        recommend: {
          title: { literal: 'Review' },
          where,
          body: { handlebars: 'Review {{ServiceName}}' },
          attributes: { owner: { literal: 'advice' }, estimate: { sql: 'value * 2' } },
        },
      },
      [1, 2],
    );
    expect(played.records.map((rows) => rows.length)).toEqual([1, 1]);
    expect(
      played.records.map((rows) => ({
        owner: rows[0]!.attributes.owner,
        advice: rows[0]!.attributes['noemata.recommendation.body'],
        estimate: rows[0]!.attributes.estimate,
      })),
    ).toEqual([
      { owner: 'detector', advice: undefined, estimate: undefined },
      where === 'value > 1'
        ? { owner: 'advice', advice: 'Review checkout', estimate: 4 }
        : { owner: 'detector', advice: undefined, estimate: undefined },
    ]);
  },
);

it('emit customization overrides advice attributes and severity while retaining detector identity', async () => {
  const played = await play(
    {
      ...base,
      alert: { levels: { warning: { above: 1 } }, emit: false },
      recommend: {
        title: { literal: 'Review' },
        body: { literal: 'Review' },
        attributes: { owner: { literal: 'advice' } },
      },
      emit: {
        log: {
          event_name: 'custom.threshold',
          severity: 'debug',
          attributes: { owner: { literal: 'emit' } },
        },
      },
    },
    [2, 2, 0],
  );
  expect(
    played.records.map((rows) =>
      rows.map((row) => [
        row.eventName,
        row.severity,
        row.attributes.owner,
        row.attributes['noemata.detection.kind'],
      ]),
    ),
  ).toEqual([
    [['custom.threshold', 'debug', 'emit', 'threshold']],
    [],
    [['custom.threshold', 'debug', 'emit', 'threshold']],
  ]);
  expect(played.metrics.flat()).toEqual([]);
});

it.each([false, true])(
  'extract emits source metadata and matched classification (alerting: %s)',
  async (alerting) => {
    const played = await playOccurrences({
      ctx,
      name: 'extract-advice',
      execute: {
        extract: {
          from: 'traces',
          select: [
            'ServiceName',
            { as: { EventName: "'source.span'" } },
            { as: { Body: 'SpanName' } },
          ],
          ...(alerting && { alert: { levels: { warning: "Body = 'original body'" } } }),
          recommend: {
            title: { literal: 'Review' },
            where: "ServiceName = 'checkout'",
            body: { handlebars: 'Inspect {{ServiceName}}' },
          },
        },
      },
      script: ['original body', 'quiet'],
      spans: (name, window) => [
        {
          service: 'checkout',
          name,
          kind: 'server',
          status: 'ok',
          startMs: Date.parse(window.from) + 1000,
          durationMs: 5,
        },
      ],
    });
    expect(played.records[0]).toMatchObject([
      {
        eventName: 'noemata.detection.extract',
        body: 'original body',
        severity: alerting ? 'warn' : 'info',
        attributes: {
          ServiceName: 'checkout',
          ...(alerting && {
            'noemata.alert.level': 'warning',
            'noemata.alert.condition': "Body = 'original body'",
          }),
          'noemata.extract.source.event_name': 'source.span',
          'noemata.recommendation.body': 'Inspect checkout',
          'noemata.detection.kind': 'extract',
        },
      },
    ]);
    expect(
      played.records.map((rows) =>
        rows.map((row) =>
          Object.fromEntries(
            Object.entries(row.attributes).filter(([key]) => key.startsWith('noemata.alert.')),
          ),
        ),
      ),
    ).toEqual([
      [
        alerting
          ? {
              'noemata.alert.level': 'warning',
              'noemata.alert.condition': "Body = 'original body'",
            }
          : {},
      ],
      [{}],
    ]);
    expect(played.metrics.flat()).toEqual([]);
  },
);

it('enriches transitions with source aggregates and the resulting severity', async () => {
  const played = await play(
    {
      ...base,
      alert: { levels: { warning: { above: 1 } } },
      recommend: {
        title: { literal: 'Review' },
        where: "severity = 'warn' AND alert_transition = 'fired' AND detection_kind = 'threshold'",
        body: { sql: "concat(any(SpanName), ': ', level)" },
        attributes: { duration: { sql: 'avg(Duration)' }, count: { sql: 'value' } },
      },
    },
    [2, 0],
  );
  expect(
    played.records.map((rows) =>
      rows.map((row) => ({
        advice: row.attributes['noemata.recommendation.body'],
        duration: row.attributes.duration,
        count: row.attributes.count,
        transition: row.attributes['noemata.alert.transition'],
      })),
    ),
  ).toEqual([
    [{ advice: 'op-0: warning', duration: 5_000_000, count: 2, transition: 'fired' }],
    [{ advice: undefined, duration: undefined, count: undefined, transition: 'resolved' }],
  ]);
});

it('keeps a detector multi filter separate from alert metrics and state', async () => {
  const played = await play(
    {
      ...base,
      alert: { levels: { warning: { above: 1 } } },
      emit: {
        multi: {
          where: 'value > 3',
          limit: 1,
          attributes: { configured: { literal: 'detector' } },
          events: [{ metric_gauge: { name: 'custom.value', value: 'value' } }],
        },
      },
    },
    [2, 4, 2, 0],
  );
  expect(
    played.metrics.map((rows) =>
      rows.map((row) => [row.name, row.signal === 'metric_gauge' ? row.value : null]).sort(),
    ),
  ).toEqual([
    [['noemata.alert.level', 2]],
    [
      ['custom.value', 4],
      ['noemata.alert.level', 2],
    ],
    [['noemata.alert.level', 2]],
    [['noemata.alert.level', 0]],
  ]);
  expect(played.metrics[1]!.find((row) => row.name === 'custom.value')!.attributes.configured).toBe(
    'detector',
  );
  expect(
    played.metrics[1]!.find((row) => row.name === 'noemata.alert.level')!.attributes.configured,
  ).toBeUndefined();
  expect(
    played.records.map((rows) => rows.map((row) => row.attributes['noemata.alert.transition'])),
  ).toEqual([['fired'], [], [], ['resolved']]);
});

it('distinguishes grouping values containing separators and retains their identity across evaluations', async () => {
  const played = await playOccurrences({
    ctx,
    name: 'group-identity',
    execute: {
      threshold: { from: 'traces', group_by: ['ServiceName', 'SpanName'], value: 'count()' },
    },
    script: [0, 1],
    spans: (_, window) =>
      [
        ['a/b', 'c'],
        ['a', 'b/c'],
        ['', ''],
      ].map(([service, name], index) => ({
        service: service!,
        name: name!,
        kind: 'server' as const,
        status: 'ok' as const,
        startMs: Date.parse(window.from) + index * 1000,
        durationMs: 1,
      })),
  });
  const identities = played.records.map((records) =>
    records.map((record) => record.attributes['noemata.detection.instance']).sort(),
  );
  expect(identities[0]).toHaveLength(3);
  expect(new Set(identities[0]).size).toBe(3);
  expect(identities[1]).toEqual(identities[0]);
});

it('formats group names and values in the detection label', async () => {
  const played = await play(
    {
      ...base,
      from: {
        from: 'traces',
        select: [
          'ServiceName',
          {
            as: {
              Text: `concat('a', char(34), 'b', char(92), 'c', char(10), 'd')`,
              Empty: "''",
              Missing: "CAST(NULL, 'Nullable(String)')",
            },
          },
        ],
      },
      group_by: ['ServiceName', 'Text', 'Empty', 'Missing'],
      alert: { levels: { warning: { above: 1 } } },
    },
    [2],
  );
  const label = 'ServiceName="checkout", Text="a\\"b\\\\c\\nd", Empty="", Missing=NULL';
  expect(played.records[0]!.map((row) => row.attributes['noemata.detection.label'])).toEqual([
    label,
  ]);
  expect(played.records[0]![0]!.body).toContain(`: ${label} fired at warning`);
});

it('assigns replay-stable distinct IDs to detector and alert log emissions', async () => {
  const detection: DetectionThreshold = {
    ...base,
    alert: { levels: { warning: { above: 0 } } },
    emit: {
      multi: {
        events: [{ log: { event_name: 'custom.one' } }, { log: { event_name: 'custom.two' } }],
      },
    },
  };
  const first = await play(detection, [1]);
  const replay = await play(detection, [1]);
  const ids = first.records.flat().map((record) => record.eventId);
  expect(ids).toHaveLength(3);
  expect(new Set(ids).size).toBe(3);
  expect(replay.records.flat().map((record) => record.eventId)).toEqual(ids);
});

it('omits an empty aggregate measurement without failing default delivery', async () => {
  const played = await play({ from: 'traces', value: 'avg(Duration)' }, [0]);
  expect(played.metrics).toEqual([[]]);
  expect(played.records[0]).toHaveLength(1);
});

it('keeps finite groups when another measurement is non-finite', async () => {
  const played = await play(
    {
      ...base,
      group_by: 'SpanName',
      value: "if(SpanName = 'op-0', toFloat64('inf'), toFloat64(count()))",
    },
    [2],
  );
  expect(
    played.metrics.flat().map((metric) => (metric.signal === 'metric_gauge' ? metric.value : null)),
  ).toEqual([1]);
});

it('preserves extraction attributes whose names overlap generated SQL metadata', async () => {
  const played = await playOccurrences({
    ctx,
    name: 'extract-collisions',
    execute: {
      extract: {
        from: 'traces',
        select: [
          {
            as: {
              severity: "'source severity'",
              detection_kind: "'source kind'",
              alert_transition: "'source transition'",
            },
          },
        ],
      },
    },
    script: [1],
    spans: (_, window) => [
      {
        service: 'checkout',
        name: 'operation',
        kind: 'server',
        status: 'ok',
        startMs: Date.parse(window.from),
        durationMs: 5,
      },
    ],
  });
  expect(played.records[0]).toMatchObject([
    {
      severity: 'info',
      attributes: {
        severity: 'source severity',
        detection_kind: 'source kind',
        alert_transition: 'source transition',
        'noemata.detection.kind': 'extract',
      },
    },
  ]);
});

it.each(['appears', 'value_change'] as const)(
  'preserves unclassified %s findings without duplicating classified ones',
  async (kind) => {
    const played = await playOccurrences({
      ctx,
      name: `unclassified-${kind}`,
      execute:
        kind === 'appears'
          ? {
              appears: {
                from: 'traces',
                group_by: 'SpanName',
                // One seed query; the default seeds in 672 batches.
                initialization: { batch: false },
                alert: { levels: { warning: "SpanName = 'v2'" } },
              },
            }
          : {
              value_change: {
                from: 'traces',
                group_by: 'ServiceName',
                value: 'SpanName',
                initialization: { batch: false },
                alert: { levels: { warning: `\`${VALUE_CHANGE_COLUMNS.value}\` = 'v2'` } },
              },
            },
      script: ['v1', 'v2', 'v3', 'v3'],
      spans: (name, window) => [
        {
          service: 'checkout',
          name,
          kind: 'server',
          status: 'ok',
          startMs: Date.parse(window.from),
          durationMs: 5,
        },
      ],
    });
    expect(
      played.records.map((rows) =>
        rows.map((row) => ({
          severity: row.severity,
          transition: row.attributes['noemata.alert.transition'],
        })),
      ),
    ).toEqual([
      [],
      [{ severity: 'warn', transition: 'fired' }],
      [{ severity: 'info', transition: undefined }],
      [],
    ]);
    expect(played.records[1]![0]!.timestamp).toEqual(Date.parse('2026-08-30T12:01:00.000Z'));
    expect(played.records[2]![0]!.timestamp).toEqual(Date.parse('2026-08-30T12:02:00.000Z'));
  },
);

it('emits the observed route pattern and the row-based frame ID', async () => {
  const played = await play(
    {
      ...base,
      observed_route: '@otel/services/{ServiceName}/ops/{Op}',
      from: {
        from: 'traces',
        select: ['ServiceName', { as: { Op: "'GET /api/x'" } }],
      },
      group_by: ['ServiceName', 'Op'],
      alert: { levels: { warning: { above: 1 } } },
    },
    [2],
  );
  expect(
    played.records[0]!.map((row) => [
      row.attributes['noemata.route'],
      row.attributes['noemata.frame_id'],
    ]),
  ).toEqual([
    ['@otel/services/{ServiceName}/ops/{Op}', '@otel/services/checkout/ops/GET%20%2Fapi%2Fx'],
  ]);
  expect(played.metrics[0]!.map((point) => point.attributes['noemata.frame_id'])).toEqual([
    '@otel/services/checkout/ops/GET%20%2Fapi%2Fx',
    '@otel/services/checkout/ops/GET%20%2Fapi%2Fx',
  ]);
});
