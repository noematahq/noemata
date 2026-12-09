import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';
import { createMemoryFrameStore } from '@noemata/frames/shared/testing/frame_fixture.ts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';
import { hostViewInstance } from '@noemata/frames/shared/testing/workflow_instance.ts';
import {
  rollupOffers,
  type RollupOffer,
} from '@noemata/frames/shared/db/resources/rollup_offer.ts';
import { CLICKHOUSE_TEST_VIEW_DIALECT } from '../../shared/testing/clickhouse_test_view_dialect.ts';
import { clickhouseRollupOffer } from '../../shared/db/rollup/rollup_offer_plan.ts';
import { installRollups, withRollupDeclarations } from './database.ts';
import { DEFAULT_CONFIG, DETECTORS, WORKFLOW_PATH, scenarioFiles } from './soak/config.ts';

const BENCHMARK = '@frames/@opentelemetry/views/traces/benchmark.resources.json';
const SQL_WORDS = new Set(['AND', 'OR', 'NOT', 'IN']);

/** The fields of a threshold, changes or burn rate detector that name what it reads. */
interface AuthoredDetector {
  from: string;
  where?: string;
  group_by?: string | string[];
  value?: string;
  sli?: string;
  require?: string;
}

test('installs each benchmark rollup with the hash that the offer of its declaration joins', async () => {
  const files = withRollupDeclarations(packFiles());
  const store = await createMemoryFrameStore(files, { dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    const targets: string[] = [];
    const installed = await installRollups(
      {
        command: ({ query }) => {
          targets.push(
            /^(CREATE TABLE|INSERT INTO) noemata_rollup_(\w+)_[0-9a-f]{6}__/
              .exec(query)!
              .slice(1)
              .join(' '),
          );
          return Promise.resolve({ query_id: '', response_headers: {} });
        },
      },
      store,
    );
    const host = await hostViewInstance(store, '@frames/@opentelemetry/detectors.workflows.json');
    const { relations } = host.invocation.parameterized;
    /** Each benchmark variant that the view table `alias` offers, by name and hash. */
    const offered = (alias: string) =>
      rollupOffers(relations.get(alias)!.viewRelation, (resource) =>
        clickhouseRollupOffer(resource, 'benchmark'),
      )
        .filter((offer) => offer.ref.startsWith(BENCHMARK))
        .flatMap((offer) => offer.planned.variants)
        .map(
          (variant) =>
            `${variant.name} ${'hash' in variant ? variant.hash.slice(0, 8) : 'refused'}`,
        )
        .sort();
    const rollups = installed.get('otel_traces')!.rollups;
    expect({
      tables: [...installed.keys()],
      rollups: rollups.map((rollup) => [
        rollup.owner.declaration.slice(BENCHMARK.length),
        rollup.from === null ? 'source' : 'cascade',
      ]),
      targets,
      traces: offered('traces'),
      entryRequests: offered('entry_requests'),
    }).toEqual({
      tables: ['otel_traces'],
      rollups: [
        ['#requests/1m', 'source'],
        ['#entries/1m', 'source'],
        ['#requests/5m', 'cascade'],
        ['#entries/5m', 'cascade'],
      ],
      // Each 5m cascade is filled after the 1m target it reads.
      targets: [
        'CREATE TABLE requests_1m',
        'INSERT INTO requests_1m',
        'CREATE TABLE entries_1m',
        'INSERT INTO entries_1m',
        'CREATE TABLE requests_5m',
        'INSERT INTO requests_5m',
        'CREATE TABLE entries_5m',
        'INSERT INTO entries_5m',
      ],
      traces: rollups
        .filter((rollup) => rollup.owner.declaration.includes('#requests/'))
        .map((rollup) => `${rollup.owner.declaration} ${rollup.hash}`)
        .sort(),
      entryRequests: rollups.map((rollup) => `${rollup.owner.declaration} ${rollup.hash}`).sort(),
    });
  } finally {
    store.dispose();
  }
});

test('the benchmark rollups store every name that the soak detectors read, apart from inline aggregates', async () => {
  const files = scenarioFiles(withRollupDeclarations(packFiles()), DEFAULT_CONFIG);
  const store = await createMemoryFrameStore(files, { dialect: CLICKHOUSE_TEST_VIEW_DIALECT });
  try {
    const host = await hostViewInstance(store, WORKFLOW_PATH);
    const { relations } = host.invocation.parameterized;
    const { workflows } = JSON.parse(files[WORKFLOW_PATH]!) as {
      workflows: Record<string, { execute: Record<string, AuthoredDetector> }>;
    };
    /** The capitalized identifiers of `text`, which name the pack's scalars and measures. */
    const names = (text: string | undefined) =>
      (text?.match(/\b[A-Z][A-Za-z0-9]*\b/g) ?? []).filter((name) => !SQL_WORDS.has(name));
    const answered = Object.fromEntries(
      DETECTORS.map((detector) => {
        const [body] = Object.values(workflows[`${detector}-0`]!.execute);
        assert(body !== undefined);
        const value = body.sli ?? body.value;
        assert(value !== undefined);
        const offers = rollupOffers(relations.get(body.from)!.viewRelation, (resource) =>
          clickhouseRollupOffer(resource, 'benchmark'),
        ).filter((offer) => offer.ref.startsWith(BENCHMARK));
        const rows = [...[body.group_by ?? []].flat(), ...names(body.where)];
        const aggregates = [value, ...names(body.require)];
        const answering = offers.find(
          (offer) =>
            rows.every((name) => offer.dimensions.has(name)) &&
            aggregates.every((name) => offer.serves(name)),
        );
        if (answering !== undefined) {
          return [detector, answering.ref.slice(BENCHMARK.length)];
        }
        const missing = (offer: RollupOffer) => [
          ...rows.filter((name) => !offer.dimensions.has(name)),
          ...aggregates.filter((name) => !offer.serves(name)),
        ];
        return [detector, { missing: offers.map(missing) }];
      }),
    );
    expect(answered).toEqual({
      service_error_rate: '#requests',
      operation_error_rate: '#entries',
      service_error_rate_change: '#requests',
      // `count()` is an inline aggregate that no declared name answers, and `IsEntrySpan` is a
      // filter dimension of `requests` that a level cannot read as a dimension.
      service_throughput_spike: { missing: [['IsEntrySpan', 'count()']] },
      burn: '#requests',
    });
  } finally {
    store.dispose();
  }
});

test('replay preparation does not load the recording database', async () => {
  const { stdout, stderr } = await promisify(execFile)(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        import { registerHooks } from 'node:module';
        registerHooks({
          resolve(specifier, context, nextResolve) {
            if (specifier === 'chdb' || specifier.startsWith('@chdb/')) {
              throw new Error('Replay loaded chDB');
            }
            return nextResolve(specifier, context);
          },
        });
        const { driverFor } = await import(${JSON.stringify(new URL('./database.ts', import.meta.url).href)});
        await driverFor(null, new Map());
      `,
    ],
    { timeout: 20_000 },
  );
  expect({ stdout, stderr }).toEqual({ stdout: '', stderr: '' });
});
