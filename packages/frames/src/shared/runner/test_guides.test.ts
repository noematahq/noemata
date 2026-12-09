import { readFileSync } from 'node:fs';
import { describe, expect, test } from 'vitest';
import { config as rxjsConfig } from 'rxjs';
import { toFragmentObject } from '@noemata/sql/to_fragment_object.ts';
import { Table } from '@noemata/table/table.ts';
import { createMockDBEngine } from '../blocks/nodes/testing/create_mock_db_runtime.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import type { FrameStateDetail, FrameTestReport } from './test_frames.ts';
import { testGuides } from './test_guides.ts';
import { DEFAULT_TEST_MAX_WINDOW_MS } from './test_window.ts';

/** The test run has no external cancellation signal. */
const signal = new AbortController().signal;

const CORE_WORKFLOW_TEMPLATES = readFileSync(
  new URL('../../../../integrations/core/@core/workflows.templates.json', import.meta.url),
  'utf8',
);

const VIEW = {
  view: { tables: { detections: { table: { from: 'otel_logs', timestamp: 'Timestamp' } } } },
};

const WORKFLOW = {
  title: 'Check',
  enabled: true,
  schedule: false,
  execute: { steps: [{ '@expr/literal': 1 }] },
};

/** A detection grouped by `Name`, so it observes a `{Name}` route beneath its host. */
const DETECTION = {
  title: 'Check',
  enabled: true,
  schedule: false,
  execute: { threshold: { from: 'logs', value: 'count()', group_by: ['Name'] } },
};

/** A guide cell that renders `block` only when the guide has an instance. */
const instanceCell = (block: unknown): string =>
  [
    '```block',
    JSON.stringify({
      '@block/case': {
        lookup: {
          from: { '@expr/get': 'instance_key' },
          null: { '@block/fragment': null },
          default: block,
        },
      },
    }),
    '```',
  ].join('\n');

/** An instance-only cell whose `cell_probe` query fails. */
const PROBE_CELL = instanceCell({
  '@block/context': {
    extend: { probe: { '@expr/query': { from: 'cell_probe', select: ['count() AS n'] } } },
    '@block/stat': { title: 'probe', value: { '@expr/get': 'probe' } },
  },
});

/** An instance-only cell that reads the instance page's `InstanceKey` route param. */
const KEY_CELL = instanceCell({ '@block/text': { text: { '@expr/get': 'InstanceKey' } } });

/** Creates a workspace where `host` defines workflows and core detection routes. */
const store = (host: string, workflows: Record<string, unknown>) =>
  createMemoryFrameStore({
    '@frames/@core/workflows.templates.json': CORE_WORKFLOW_TEMPLATES,
    [`@frames/${host}/index.frame.json`]: JSON.stringify(VIEW),
    '@frames/+/detections/workflows/{WorkflowName}/index.frame.json': JSON.stringify({
      ...VIEW,
      scope: { params: ['WorkflowName'] },
    }),
    '@frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json':
      JSON.stringify({ ...VIEW, scope: { params: ['InstanceKey'] } }),
    [`@frames/${host}/index.workflows.json`]: JSON.stringify({ workflows }),
  });

/**
 * Creates a mock engine that returns detection instances in order, then no
 * rows, and fails `cell_probe` queries. Each workflow consumes the next
 * lookup result.
 */
function engine(
  instances: readonly string[],
  subjects: readonly { subject: string; route: string }[] = [],
) {
  const lookups = instances.map((key, index) =>
    Table.fromArrays({
      InstanceKey: [key],
      Subject: [subjects[index]?.subject ?? ''],
      Route: [subjects[index]?.route ?? ''],
    }),
  );
  return createMockDBEngine({
    query: async (fragment) => {
      const { sql } = toFragmentObject(fragment);
      if (sql.includes('cell_probe')) {
        throw new Error('cell_probe failed');
      }
      return lookups.shift() ?? Table.fromArrays({ InstanceKey: [], Subject: [], Route: [] });
    },
  });
}

/** Each outcome as `<workflow name> (<label>): <status>`. */
const summarize = (report: FrameTestReport) =>
  report.outcomes.map((outcome) => {
    const name = outcome.target.split('#')[1];
    const status =
      outcome.skipped !== undefined
        ? `skipped: ${outcome.skipped}`
        : outcome.errors.length > 0
          ? `error: ${outcome.errors.map((error) => error.message).join('; ')}`
          : outcome.settled
            ? 'ok'
            : 'unsettled';
    return `${name} (${outcome.label}): ${status}`;
  });

const run = async (
  host: string,
  workflows: Record<string, unknown>,
  instances: readonly string[],
  only?: ReadonlySet<string>,
) =>
  testGuides({
    frameStore: await store(host, workflows),
    dbEngine: engine(instances),
    only,
    maxWindowMs: DEFAULT_TEST_MAX_WINDOW_MS,
    roundTimerange: false,
    triggers: false,
    signal,
  });

describe('testGuides', () => {
  test('fails concurrent guides on an escaped error without attributing it to a guide', async () => {
    const report = await testGuides({
      frameStore: await store('svc', { check: { ...WORKFLOW, guide: 'Prose.' } }),
      dbEngine: createMockDBEngine({
        query: async () => {
          rxjsConfig.onUnhandledError!(new Error('guide lookup escaped'));
          return Table.fromArrays({ InstanceKey: [], Subject: [], Route: [] });
        },
      }),
      concurrency: 2,
      maxWindowMs: DEFAULT_TEST_MAX_WINDOW_MS,
      roundTimerange: false,
      triggers: false,
      signal,
    });
    expect(report.ok).toBe(false);
    expect(report.unhandledErrors).toContain('guide lookup escaped');
    expect(report.outcomes.every((outcome) => outcome.errors.length === 0)).toBe(true);
  });

  test('renders each guide without an instance and on its latest instance page', async () => {
    const report = await run(
      'svc',
      {
        firing: { ...WORKFLOW, guide: `Prose.\n\n${PROBE_CELL}` },
        keyed: { ...WORKFLOW, guide: `Prose.\n\n${KEY_CELL}` },
        quiet: { ...WORKFLOW, guide: 'Prose only.' },
        unguided: WORKFLOW,
      },
      ['k1', 'k2'],
    );
    expect({ ok: report.ok, outcomes: summarize(report) }).toEqual({
      ok: false,
      outcomes: [
        'firing (guide on workflow page): ok',
        expect.stringMatching(/^firing \(guide on instance page\): error: .*cell_probe failed/),
        'keyed (guide on workflow page): ok',
        'keyed (guide on instance page): ok',
        'quiet (guide on workflow page): ok',
        'quiet (guide on instance page): skipped: the workflow has no detection record in the window this route renders at',
      ],
    });
  });

  test('drops the subject of a record observed under a route the detection no longer observes', async () => {
    const frameStore = await createMemoryFrameStore({
      '@frames/@core/workflows.templates.json': CORE_WORKFLOW_TEMPLATES,
      '@frames/svc/index.frame.json': JSON.stringify(VIEW),
      '@frames/svc/{Name}/index.frame.json': JSON.stringify({
        ...VIEW,
        scope: { params: ['Name'] },
      }),
      '@frames/+/detections/workflows/{WorkflowName}/index.frame.json': JSON.stringify({
        ...VIEW,
        scope: { params: ['WorkflowName'] },
      }),
      '@frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json':
        JSON.stringify({ ...VIEW, scope: { params: ['InstanceKey'] } }),
      '@frames/svc/index.workflows.json': JSON.stringify({
        workflows: {
          current: { ...DETECTION, guide: `Prose.\n\n${KEY_CELL}` },
          moved: { ...DETECTION, guide: `Prose.\n\n${KEY_CELL}` },
        },
      }),
    });
    const report = await testGuides({
      frameStore,
      // Both rules observe `svc/{Name}`; the record of `moved` was observed under a route that no longer exists.
      dbEngine: engine(
        ['k1', 'k2'],
        [
          { subject: 'svc/a', route: 'svc/{Name}' },
          { subject: 'svc/old/a', route: 'svc/old/{Name}' },
        ],
      ),
      maxWindowMs: DEFAULT_TEST_MAX_WINDOW_MS,
      roundTimerange: false,
      triggers: false,
      signal,
    });
    expect({ ok: report.ok, outcomes: summarize(report) }).toEqual({
      ok: true,
      outcomes: [
        'current (guide on workflow page): ok',
        'current (guide on instance page): ok',
        'moved (guide on workflow page): ok',
        'moved (guide on instance page): ok',
      ],
    });
  });

  test('renders a guide hosted by a route whose segments need encoding', async () => {
    const report = await run(
      'check out%',
      { firing: { ...WORKFLOW, guide: `Prose.\n\n${KEY_CELL}` } },
      ['k 1%'],
    );
    expect(summarize(report)).toEqual([
      'firing (guide on workflow page): ok',
      'firing (guide on instance page): ok',
    ]);
  });

  test('renders guides hosted by literal folders whose names contain escapes', async () => {
    const reports = await Promise.all(
      ['check%20out', 'a%2Fb'].map((host) =>
        run(host, { firing: { ...WORKFLOW, guide: `Prose.\n\n${KEY_CELL}` } }, ['k1']),
      ),
    );
    expect(reports.map(summarize)).toEqual([
      ['firing (guide on workflow page): ok', 'firing (guide on instance page): ok'],
      ['firing (guide on workflow page): ok', 'firing (guide on instance page): ok'],
    ]);
  });

  test("reads windows from the settings of the workflow's concrete host", async () => {
    const frameStore = await createMemoryFrameStore({
      '@frames/@core/workflows.templates.json': CORE_WORKFLOW_TEMPLATES,
      '@frames/services/{ServiceName}/index.frame.json': JSON.stringify({
        ...VIEW,
        scope: { params: ['ServiceName'] },
      }),
      '@frames/services/checkout/+/detections/index.frame.json': JSON.stringify({
        ...VIEW,
        settings: { default_timerange: { from: { value: -12, unit: 'hours' } } },
      }),
      '@frames/+/detections/workflows/{WorkflowName}/index.frame.json': JSON.stringify({
        ...VIEW,
        scope: { params: ['WorkflowName'] },
      }),
      '@frames/+/detections/workflows/{WorkflowName}/instances/{InstanceKey}/index.frame.json':
        JSON.stringify({ ...VIEW, scope: { params: ['InstanceKey'] } }),
      '@frames/services/checkout/index.workflows.json': JSON.stringify({
        workflows: { firing: { ...WORKFLOW, guide: 'Prose only.' } },
      }),
    });
    const details: FrameStateDetail[] = [];
    await testGuides({
      frameStore,
      dbEngine: engine(['k1']),
      maxWindowMs: 24 * 3_600_000,
      roundTimerange: false,
      triggers: false,
      signal,
      onEvent: (event) => {
        if ('finished' in event) {
          details.push(event.finished.detail);
        }
      },
    });
    expect(details.map(({ window }) => window && (window.end - window.start) / 3_600_000)).toEqual([
      12, 12,
    ]);
  });

  test('renders only the workflows defined in `only`', async () => {
    const report = await run(
      'svc',
      { quiet: { ...WORKFLOW, guide: 'Prose only.' } },
      [],
      new Set(['@frames/other.workflows.json']),
    );
    expect(report).toEqual({ ok: true, outcomes: [], unhandledErrors: [] });
  });
});
