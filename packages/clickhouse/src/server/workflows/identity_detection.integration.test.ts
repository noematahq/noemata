import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { timestamp, TimeUnit, Type, uint32 } from '@uwdata/flechette';
import type { EffectEmitLogRecord } from '@noemata/frames/shared/effects/trigger_context.ts';
import type { FramesIntegrationContext } from '@noemata/frames/shared/testing/integration/frames_integration_context.ts';
import { Table } from '@noemata/table/table.ts';
import {
  SEEN_STATE_COLUMNS,
  SEEN_STATE_KEY,
} from '@noemata/frames/shared/workflows/detection/seen_state.ts';
import type {
  DetectionAppears,
  DetectionSource,
} from '@noemata/frames-schema/workflows/detection/detection_schema.ts';
import type { WorkflowExecute } from '@noemata/frames-schema/workflows/workflow_definition.ts';
import type { AlertRetireReason } from '@noemata/frames/shared/workflows/detection/alert_config.ts';
import {
  decodeStepValue,
  encodeStepValue,
} from '@noemata/frames/shared/workflows/runtime/step_value_codec.ts';
import { createClickHouseFramesDB } from '../frames/clickhouse_frames_db.ts';
import {
  occurrenceWindow,
  playOccurrences,
  runOccurrence,
  occurrenceRuntime,
  scenarioDefinition,
  tracesHost,
  T0,
  type ScenarioState,
} from './detection_scenario.ts';
import { expectPlannerRefusals } from './planner_coverage_setup.ts';

// The identity detections' seen set is a query (`seen_query.ts`), so its
// behaviour is exercised against a real ClickHouse: a mock engine cannot
// evaluate the advance join. Each scenario plays a presence script
// occurrence by occurrence over a dataset that gains spans as time passes.

// Epoch-second carried sets advance in ClickHouse because in-memory
// `toDateTime64` reads only temporal operands.
expectPlannerRefusals({ 'a case projection item is not supported in memory': 2 });

let ctx: FramesIntegrationContext;

beforeAll(async () => {
  ctx = await createClickHouseFramesDB({ engine: 'Memory' });
});

afterAll(async () => {
  await ctx?.dispose();
});

interface Played {
  /** The records each occurrence emitted, in occurrence order. */
  records: EffectEmitLogRecord[][];
  /** The seen set staged by the last occurrence. */
  seen: Table;
  /** The records of the retirement run after the script; empty when the script requested none. */
  retired: EffectEmitLogRecord[];
}

/**
 * Play a presence script: before occurrence `n`, the services listed at
 * index `n - 1` each report one span 15s before the window's end. The first
 * occurrence seeds over the horizon, so its script entry is the pre-existing
 * population.
 */
async function play(options: {
  execute: WorkflowExecute;
  presence: ReadonlyArray<readonly string[]>;
  retire?: AlertRetireReason;
}): Promise<Played> {
  const played = await playOccurrences({
    ctx,
    name: 'identity',
    execute: options.execute,
    script: options.presence,
    ...(options.retire !== undefined && { retire: options.retire }),
    spans: (services, window) =>
      services.map((service) => ({
        service,
        name: 'heartbeat',
        kind: 'server' as const,
        startMs: Date.parse(window.to) - 15_000,
        durationMs: 5,
        status: 'ok' as const,
      })),
  });
  const last = played.states.at(-1);
  if (last === undefined || last === null) {
    throw new Error('the last occurrence exported no state');
  }
  return {
    records: played.records,
    seen: decodeStepValue(last.entries[SEEN_STATE_KEY]!) as Table,
    retired: played.retirement?.records ?? [],
  };
}

function names(records: readonly EffectEmitLogRecord[]): string[] {
  return records
    .map((record) =>
      record.attributes['noemata.alert.transition'] !== undefined
        ? `alert:${String(record.attributes['noemata.alert.transition'])}`
        : record.eventName,
    )
    .sort();
}

function seenRows(seen: Table): Array<Record<string, unknown>> {
  return seen
    .toRecords()
    .map((row) => ({
      ServiceName: row.ServiceName,
      misses: row.misses,
      present_count: row.present_count,
      recorded: row.recorded,
    }))
    .sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName)));
}

describe('identity detections on chDB', () => {
  it.for(['appears', 'disappears'] as const)(
    'matches an unsplit %s seed across historical slices',
    async (variant) => {
      const dataset = await ctx.createDataset();
      try {
        await dataset.ingest({
          spans: [
            { service: 'a', startMs: T0 - 110_000 },
            { service: 'b', startMs: T0 - 60_000 },
            { service: 'a', startMs: T0 + 10_000 },
          ].map((span) => ({
            ...span,
            name: 'heartbeat',
            kind: 'server' as const,
            durationMs: 5,
            status: 'ok' as const,
          })),
        });
        using host = await tracesHost(ctx, dataset, 'seed-equivalence');
        const execute = (max_source_range: '1m' | '3m'): WorkflowExecute => {
          const definition = {
            from: 'traces' as const,
            group_by: 'ServiceName',
            initialization: { max_source_range },
          };
          return variant === 'appears'
            ? { appears: { ...definition, remember: '3m' } }
            : { disappears: { ...definition, forget: '3m' } };
        };
        const results = [];
        for (const range of ['1m', '3m'] as const) {
          results.push(
            await runOccurrence({
              runtime: await occurrenceRuntime(
                host,
                scenarioDefinition('seed-equivalence', execute(range)),
              ),
              runId: range,
              window: occurrenceWindow(1),
              state: null,
            }),
          );
        }
        expect(
          results.map((result) => ({ slices: result.slices, records: result.records })),
        ).toEqual([
          { slices: 3, records: [] },
          { slices: 1, records: [] },
        ]);
        const rows = results.map((result) => {
          const seen = decodeStepValue(result.state!.entries[SEEN_STATE_KEY]!) as Table;
          return seen
            .toRecords()
            .sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName)));
        });
        expect(rows[0]).toEqual(rows[1]);
        expect(rows[0]).toHaveLength(2);
      } finally {
        await dataset.dispose();
      }
    },
  );
  const SUBJECT = { 'subject.type': { literal: 'service' } } as const;
  /**
   * Seeds the identities with one query over the history. The default seeds
   * in 15-minute batches over 7 days, which is 672 queries.
   */
  const SINGLE_SEED = { batch: false } as const;

  it.for(['appears', 'disappears'] as const)(
    '%s emits authored change properties',
    async (variant) => {
      const definition = {
        from: 'traces',
        group_by: 'ServiceName',
        initialization: SINGLE_SEED,
        change: {
          of: { literal: 'service' },
          from: { literal: 'previous' },
          to: { sql: 'ServiceName' },
        },
      } as const;
      const played = await play({
        execute: variant === 'appears' ? { appears: definition } : { disappears: definition },
        presence: variant === 'appears' ? [[], ['checkout']] : [['checkout'], []],
      });
      expect(played.records.map(names)).toEqual([[], [`noemata.detection.${variant}`]]);
      expect(played.records[1]![0]!.attributes).toMatchObject({
        [`noemata.${variant}.of`]: 'service',
        [`noemata.${variant}.from`]: 'previous',
        [`noemata.${variant}.to`]: 'checkout',
        'noemata.detection.kind': variant,
        'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      });
    },
  );

  it('appears: the first run seeds silently, a new identity records an appearance at its first sighting', async () => {
    const played = await play({
      execute: {
        appears: {
          from: 'traces',
          group_by: 'ServiceName',
          initialization: SINGLE_SEED,
          attributes: SUBJECT,
        },
      },
      presence: [['cart'], ['cart'], ['cart', 'checkout'], ['cart', 'checkout']],
    });
    expect(played.records.map(names)).toEqual([[], [], ['noemata.detection.appears'], []]);
    const appeared = played.records[2]![0]!;
    // Timestamped at the first sighting: 15s before the third window's end.
    expect(appeared.timestamp).toBe(Date.parse(occurrenceWindow(3).to) - 15_000);
    expect(appeared.attributes).toMatchObject({
      'noemata.detection.kind': 'appears',
      'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      'noemata.detection.group.ServiceName': 'checkout',
      'noemata.appears.first_seen': new Date(
        Date.parse(occurrenceWindow(3).to) - 15_000,
      ).toISOString(),
      'noemata.appears.last_seen': new Date(
        Date.parse(occurrenceWindow(3).to) - 15_000,
      ).toISOString(),
      'subject.type': 'service',
    });
    expect(seenRows(played.seen)).toEqual([
      { ServiceName: 'cart', misses: 0, present_count: 4, recorded: true },
      { ServiceName: 'checkout', misses: 0, present_count: 2, recorded: true },
    ]);
  });

  it('appears: for debounces the appearance and levels classify one-shot fired records', async () => {
    const played = await play({
      execute: {
        appears: {
          from: 'traces',
          group_by: 'ServiceName',
          initialization: SINGLE_SEED,
          alert: { for: 2, levels: { warning: "ServiceName != ''" } },
          attributes: SUBJECT,
        },
      },
      presence: [
        ['cart'],
        ['cart', 'checkout'],
        ['cart'],
        ['cart', 'checkout'],
        ['cart', 'checkout'],
      ],
    });
    // Checkout's first sighting resets on the miss (no_data: resolve), so
    // the second consecutive sighting is occurrence 5.
    expect(played.records.map(names)).toEqual([[], [], [], [], ['alert:fired']]);
    const fired = played.records[4]!.find(
      (record) => record.attributes['noemata.alert.transition'] !== undefined,
    )!;
    expect(fired.attributes).toMatchObject({
      'noemata.alert.transition': 'fired',
      'noemata.alert.level': 'warning',
      'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      'subject.type': 'service',
    });
  });

  it('appears: a return within remember is not a new appearance; after the drop it is', async () => {
    const played = await play({
      execute: { appears: { from: 'traces', group_by: 'ServiceName', remember: 2 } },
      presence: [
        ['cart', 'checkout'],
        ['cart'],
        ['cart', 'checkout'],
        ['cart'],
        ['cart'],
        ['cart', 'checkout'],
      ],
    });
    // Occurrence 3: back after one miss, still remembered. Occurrence 6:
    // back after two misses, which dropped it at occurrence 5.
    expect(played.records.map(names)).toEqual([[], [], [], [], [], ['noemata.detection.appears']]);
  });

  it('disappears: the first miss records the disappearance once per episode', async () => {
    const played = await play({
      execute: { disappears: { from: 'traces', group_by: 'ServiceName', forget: 5 } },
      presence: [
        ['cart', 'checkout'],
        ['cart', 'checkout'],
        ['cart'],
        ['cart'],
        ['cart', 'checkout'],
        ['cart'],
      ],
    });
    expect(played.records.map(names)).toEqual([
      [],
      [],
      ['noemata.detection.disappears'],
      [],
      [],
      ['noemata.detection.disappears'],
    ]);
    const gone = played.records[2]![0]!;
    expect(gone.timestamp).toBe(Date.parse(occurrenceWindow(3).to));
    expect(gone.attributes).toMatchObject({
      'noemata.detection.kind': 'disappears',
      'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      'noemata.disappears.last_seen': new Date(
        Date.parse(occurrenceWindow(2).to) - 15_000,
      ).toISOString(),
    });
  });

  it('disappears: the grace gates the fire, reappearance resolves', async () => {
    const played = await play({
      execute: {
        disappears: {
          from: 'traces',
          group_by: 'ServiceName',
          forget: 10,
          alert: { for: 2, levels: { warning: 'misses >= 1' } },
          attributes: SUBJECT,
        },
      },
      presence: [['cart', 'checkout'], ['cart'], ['cart'], ['cart', 'checkout']],
    });
    expect(played.records.map(names)).toEqual([[], [], ['alert:fired'], ['alert:resolved']]);
    const fired = played.records[2]!.find(
      (record) => record.attributes['noemata.alert.transition'] !== undefined,
    )!;
    expect(fired.attributes).toMatchObject({
      'noemata.alert.level': 'warning',
      'noemata.detection.instance': expect.stringMatching(/^[a-f0-9]{64}$/),
      'noemata.alert.condition': 'misses >= 1',
    });
  });

  it('disappears: retires a firing instance from the stored detection', async () => {
    const played = await play({
      execute: {
        disappears: {
          from: 'traces',
          group_by: 'ServiceName',
          forget: 10,
          alert: { levels: { warning: 'misses >= 1' } },
          attributes: SUBJECT,
        },
      },
      presence: [['cart', 'checkout'], ['cart']],
      retire: 'version',
    });
    expect(played.records.map(names)).toEqual([[], ['alert:fired']]);
    const fired = played.records[1]!.find(
      (record) => record.attributes['noemata.alert.transition'] !== undefined,
    )!;
    expect(played.retired).toMatchObject([
      {
        attributes: {
          'noemata.alert.transition': 'retired',
          'noemata.alert.previous_level': 'warning',
          'noemata.alert.reason': 'version',
          'noemata.detection.instance': fired.attributes['noemata.detection.instance'],
          'noemata.detection.group.ServiceName': 'checkout',
          'subject.type': 'service',
        },
      },
    ]);
  });

  it('disappears: the forget horizon drops the identity and resolves the firing alert', async () => {
    const played = await play({
      execute: {
        disappears: {
          from: 'traces',
          group_by: 'ServiceName',
          forget: 3,
          alert: { levels: { warning: 'misses >= 1' } },
        },
      },
      presence: [['cart', 'checkout'], ['cart'], ['cart'], ['cart'], ['cart']],
    });
    // Miss 1 fires; miss 3 drops the identity, and the absent instance
    // resolves under no_data: resolve.
    expect(played.records.map(names)).toEqual([[], ['alert:fired'], [], ['alert:resolved'], []]);
    expect(seenRows(played.seen)).toEqual([
      { ServiceName: 'cart', misses: 0, present_count: 5, recorded: true },
    ]);
  });

  it('disappears: no_data hold keeps the alert firing past forget until the identity returns', async () => {
    const played = await play({
      execute: {
        disappears: {
          from: 'traces',
          group_by: 'ServiceName',
          forget: 3,
          alert: { no_data: 'hold', levels: { warning: 'misses >= 1' } },
        },
      },
      presence: [
        ['cart', 'checkout'],
        ['cart'],
        ['cart'],
        ['cart'],
        ['cart'],
        ['cart', 'checkout'],
      ],
    });
    // Dropped at miss 3, held firing while absent, resolved on the return
    // (occurrence 6 sees it as a fresh identity with misses 0).
    expect(played.records.map(names)).toEqual([
      [],
      ['alert:fired'],
      [],
      [],
      [],
      ['alert:resolved'],
    ]);
  });
});

/**
 * Tests detections over a `DateTime` `_ts`, as used by collector metric time
 * columns and returned to Arrow as `UInt32` seconds.
 */
describe('identity detections over a DateTime _ts on chDB', () => {
  const SOURCE: DetectionSource = {
    from: 'traces',
    select: ['ServiceName', { as: { _ts: 'toDateTime(Timestamp)' } }],
  };

  /** The Arrow type each stored representation of the carried seen set's times uses. */
  const CARRIED_TYPES = {
    timestamps: timestamp(TimeUnit.MILLISECOND, 'UTC'),
    'epoch seconds': uint32(),
  } as const;
  type Carried = keyof typeof CARRIED_TYPES;

  /** `state` with the seen set's times stored as `carried`, as `ms` holds them in milliseconds. */
  function withCarriedTimes(state: ScenarioState, carried: Carried): ScenarioState {
    const seen = decodeStepValue(state!.entries[SEEN_STATE_KEY]!) as Table;
    const rows = seen.toRecords();
    const time = (value: unknown) =>
      carried === 'timestamps' ? value : Math.floor(Number(value) / 1000);
    const rewritten = Table.fromArrays(
      Object.fromEntries(
        seen.names.map((name) => [
          name,
          rows.map((row) =>
            name === SEEN_STATE_COLUMNS.firstSeen || name === SEEN_STATE_COLUMNS.lastSeen
              ? time(row[name])
              : row[name],
          ),
        ]),
      ),
      {
        types: {
          ...Object.fromEntries(seen.fields().map((field) => [field.name, field.type])),
          [SEEN_STATE_COLUMNS.firstSeen]: CARRIED_TYPES[carried],
          [SEEN_STATE_COLUMNS.lastSeen]: CARRIED_TYPES[carried],
        },
      },
    );
    return { entries: { ...state!.entries, [SEEN_STATE_KEY]: encodeStepValue(rewritten) } };
  }

  /** The seen set's identities with their sighting span as ISO strings, and the span's Arrow type. */
  function seenSpans(state: ScenarioState) {
    const seen = decodeStepValue(state!.entries[SEEN_STATE_KEY]!) as Table;
    const types = new Set(
      seen
        .fields()
        .filter(
          (field) =>
            field.name === SEEN_STATE_COLUMNS.firstSeen ||
            field.name === SEEN_STATE_COLUMNS.lastSeen,
        )
        .map((field) => field.type.typeId),
    );
    return {
      types: [...types],
      rows: seen
        .toRecords()
        .map((row) => ({
          ServiceName: row.ServiceName,
          first_seen: new Date(Number(row.first_seen)).toISOString(),
          last_seen: new Date(Number(row.last_seen)).toISOString(),
        }))
        .sort((a, b) => String(a.ServiceName).localeCompare(String(b.ServiceName))),
    };
  }

  /** 15s before the end of occurrence `occurrence`, where its heartbeats land. */
  const heartbeat = (occurrence: number) =>
    new Date(Date.parse(occurrenceWindow(occurrence).to) - 15_000).toISOString();

  it.for(
    (['appears', 'disappears'] as const).flatMap((variant) =>
      (Object.keys(CARRIED_TYPES) as Carried[]).map((carried) => [variant, carried] as const),
    ),
  )('%s advances a carried seen set that stores its times as %s', async ([variant, carried]) => {
    const dataset = await ctx.createDataset();
    try {
      // Occurrence 1 sees cart and checkout; occurrence 2 sees cart only.
      await dataset.ingest({
        spans: [
          { service: 'cart', at: 1 },
          { service: 'checkout', at: 1 },
          { service: 'cart', at: 2 },
        ].map(({ service, at }) => ({
          service,
          name: 'heartbeat',
          kind: 'server' as const,
          startMs: Date.parse(heartbeat(at)),
          durationMs: 5,
          status: 'ok' as const,
        })),
      });
      using host = await tracesHost(ctx, dataset, `datetime-${variant}`);
      const definition: DetectionAppears = {
        from: SOURCE,
        group_by: 'ServiceName',
        initialization: { batch: false },
      };
      const runtime = await occurrenceRuntime(
        host,
        scenarioDefinition(
          `datetime-${variant}`,
          variant === 'appears'
            ? { appears: definition }
            : // The levels read `last_seen_at` in the flags statement after the advance.
              { disappears: { ...definition, alert: { levels: { warning: 'misses >= 1' } } } },
        ),
      );
      const seeded = await runOccurrence({
        runtime,
        runId: 'seed',
        window: occurrenceWindow(1),
        state: null,
      });
      const advanced = await runOccurrence({
        runtime,
        runId: 'advance',
        window: occurrenceWindow(2),
        state: withCarriedTimes(seeded.state, carried),
      });
      expect(seenSpans(seeded.state).types).toEqual([Type.Timestamp]);
      expect(seenSpans(advanced.state)).toEqual({
        types: [Type.Timestamp],
        rows: [
          { ServiceName: 'cart', first_seen: heartbeat(1), last_seen: heartbeat(2) },
          { ServiceName: 'checkout', first_seen: heartbeat(1), last_seen: heartbeat(1) },
        ],
      });
      expect(advanced.records.map((record) => record.attributes)).toEqual(
        variant === 'appears'
          ? []
          : [
              expect.objectContaining({
                'noemata.alert.transition': 'fired',
                'noemata.detection.group.ServiceName': 'checkout',
              }),
            ],
      );
    } finally {
      await dataset.dispose();
    }
  });
});
