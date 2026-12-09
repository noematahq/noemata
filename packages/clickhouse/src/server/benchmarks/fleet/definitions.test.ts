import { expect, test } from 'vitest';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../../shared/testing/clickhouse_test_view_dialect.ts';
import { DEFAULT_CONFIG, FLEET_KINDS, parseMix, type FleetConfig } from './config.ts';
import {
  fleetFiles,
  fleetWorkflows,
  HOST_FRAME,
  THRESHOLD_GROUPINGS,
  thresholdGroupings,
} from './definitions.ts';

const config: FleetConfig = { ...DEFAULT_CONFIG, workflows: 1000 };

/** The body of a workflow's single detection variant. */
function body(execute: unknown): Record<string, unknown> {
  return Object.values(execute as Record<string, Record<string, unknown>>)[0]!;
}

test('workflow i is the same for every count and every run', () => {
  const small = fleetWorkflows(config, 50);
  expect(fleetWorkflows(config, 50)).toEqual(small);
  expect(fleetWorkflows(config, 400).slice(0, 50)).toEqual(small);
  const reseeded = fleetWorkflows({ ...config, seed: 2 }, 50);
  expect(reseeded.map(({ definition }) => definition)).not.toEqual(
    small.map(({ definition }) => definition),
  );
});

test('kinds follow the mix weights', () => {
  const counts = (mix: string) =>
    Object.fromEntries(
      FLEET_KINDS.map((kind) => [
        kind,
        fleetWorkflows({ ...config, mix: parseMix(mix) }, 1000).filter(
          (workflow) => workflow.kind === kind,
        ).length,
      ]),
    );
  expect(counts('threshold:5,threshold_ungrouped:2,changes:1,appears:1,burn_rate:1')).toEqual({
    threshold: 461,
    threshold_ungrouped: 216,
    changes: 109,
    appears: 98,
    burn_rate: 116,
  });
  expect(counts('changes:1')).toEqual({
    threshold: 0,
    threshold_ungrouped: 0,
    changes: 1000,
    appears: 0,
    burn_rate: 0,
  });
});

test('definitions differ in their operands, groupings, filters, and emits', () => {
  const workflows = fleetWorkflows(config, 1000);
  const bodies = workflows.map(({ definition }) =>
    'execute' in definition ? body(definition.execute) : {},
  );
  const distinct = (pick: (body: Record<string, unknown>) => unknown) =>
    new Set(bodies.map((body) => JSON.stringify(pick(body) ?? null))).size;
  expect(new Set(bodies.map((body) => JSON.stringify(body))).size).toBe(1000);
  expect(distinct((body) => body.where)).toBeGreaterThan(500);
  expect(distinct((body) => body.group_by)).toBeGreaterThanOrEqual(5);
  expect(distinct((body) => body.value)).toBeGreaterThanOrEqual(8);
  expect(
    distinct((body) => (body.alert as { levels?: unknown } | undefined)?.levels),
  ).toBeGreaterThan(500);
  expect(distinct((body) => body.emit)).toBeGreaterThanOrEqual(4);
  expect(
    distinct((body) => (body.alert as { emit?: unknown } | undefined)?.emit),
  ).toBeGreaterThanOrEqual(4);
  const ungrouped = workflows.filter((workflow) => workflow.kind === 'threshold_ungrouped');
  expect(
    ungrouped.every(
      ({ definition }) =>
        'execute' in definition && body(definition.execute).group_by === undefined,
    ),
  ).toBe(true);
});

test('the default groupings are the first five of the catalog', () => {
  expect(thresholdGroupings(5)).toEqual({
    traces: ['ServiceName', ['ServiceName', 'SpanName'], ['ServiceName', 'ServiceVersion']],
    entry_requests: ['ServiceName', ['ServiceName', 'Operation']],
  });
  const keys = THRESHOLD_GROUPINGS.map((grouping) => JSON.stringify(grouping));
  expect(new Set(keys).size).toBe(keys.length);
  expect(THRESHOLD_GROUPINGS).toHaveLength(155);
  expect(() => thresholdGroupings(1)).toThrow('--groupings must be an integer from 2 to 155');
  expect(() => thresholdGroupings(156)).toThrow('--groupings must be an integer from 2 to 155');
});

test('grouped thresholds draw from the configured number of groupings', () => {
  const groupings = (count: number, workflows: number) =>
    new Set(
      fleetWorkflows({ ...config, mix: parseMix('threshold:1'), groupings: count }, workflows).map(
        ({ definition }) => {
          const { from, group_by } = 'execute' in definition ? body(definition.execute) : {};
          return JSON.stringify([from, group_by]);
        },
      ),
    ).size;
  expect(groupings(5, 1000)).toBe(5);
  expect(groupings(40, 1000)).toBe(40);
  expect(groupings(155, 3000)).toBe(155);
  // A grouping count changes only the group_by of a workflow and the draws after it.
  const base = fleetWorkflows(config, 200);
  const wider = fleetWorkflows({ ...config, groupings: 40 }, 200);
  expect(wider.map(({ kind }) => kind)).toEqual(base.map(({ kind }) => kind));
});

test('workflows spread over the frames and their files, and each frame copies the host frame', () => {
  const packs = packFiles();
  const { files, workflows } = fleetFiles(packs, config, 100);
  const paths = new Set(workflows.map((workflow) => workflow.path));
  expect(paths.size).toBe(config.frames * config.files_per_frame);
  expect(workflows.slice(0, 3).map((workflow) => workflow.path)).toEqual([
    '@frames/@fleet/frame-0/rules-0.workflows.json',
    '@frames/@fleet/frame-1/rules-0.workflows.json',
    '@frames/@fleet/frame-2/rules-0.workflows.json',
  ]);
  for (let frame = 0; frame < config.frames; frame++) {
    expect(files[`@frames/@fleet/frame-${frame}/index.frame.json`]).toBe(packs[HOST_FRAME]);
  }
  const listed = [...paths].flatMap((path) =>
    Object.keys((JSON.parse(files[path]!) as { workflows: object }).workflows),
  );
  expect(listed.sort()).toEqual(workflows.map((workflow) => workflow.name).sort());
});

test('generated workflows files pass schema validation', async () => {
  const { files, workflows } = fleetFiles(packFiles(), config, 300);
  const store = await createMemoryFrameStore(files, { dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    const paths = new Set(workflows.map((workflow) => workflow.path));
    const { entries, errors } = await store.listWorkflows(undefined, 'all', paths);
    expect([...errors.values()].flat().map(String)).toEqual([]);
    expect(entries).toHaveLength(300);
  } finally {
    store.dispose();
  }
});
