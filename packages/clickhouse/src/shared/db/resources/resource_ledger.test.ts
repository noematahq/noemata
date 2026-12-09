import { describe, expect, it } from 'vitest';
import {
  applyLedgerChange,
  describeLedgerChange,
  deserializeTableLedger,
  EMPTY_TABLE_LEDGER,
  ledgerAccelerators,
  ledgerPath,
  ledgerResourceFields,
  ledgerRollups,
  ledgerTableOf,
  serializeTableLedger,
  type LedgerChange,
  type LedgerColumn,
  type LedgerIndex,
  type LedgerProjection,
  type LedgerResource,
  type LedgerRollup,
  type TableLedger,
} from './resource_ledger.ts';
import { LedgerFormatError } from './resource_install_errors.ts';

const TABLE = 'otel.otel_traces';
const FILE = "@frames/acceleration/o'brien.resources.json";
const HOST = 'services/checkout';
const CREATED = Date.UTC(2026, 0, 1);
const NOW = Date.UTC(2026, 0, 3);

const BASE = {
  source: TABLE,
  frameId: HOST,
  createdAtMs: CREATED,
  retiredAtMs: null,
  retainUntilMs: null,
};

const COLUMN: LedgerColumn = {
  ...BASE,
  name: '__nm_1111aaaa',
  declaration: `${FILE}#pod`,
  expression: "ResourceAttributes['k8s.pod.name']",
  type: 'LowCardinality(String)',
  materializedAtMs: Date.UTC(2026, 0, 1, 0, 5),
};

const INDEX: LedgerIndex = {
  ...BASE,
  name: '__nm_2222bbbb',
  declaration: `${FILE}#pod_filter`,
  expression: '__nm_1111aaaa',
  type: 'bloom_filter(0.01)',
  materializedAtMs: null,
  retiredAtMs: Date.UTC(2026, 0, 2),
  retainUntilMs: Date.UTC(2026, 0, 9),
};

const PROJECTION: LedgerProjection = {
  ...BASE,
  name: '__nm_3333cccc',
  declaration: `${FILE}#by_pod`,
  orderBy: ['__nm_1111aaaa', 'Timestamp'],
  columns: ['Duration', 'ServiceName'],
  materializedAtMs: null,
};

const ROLLUP: LedgerRollup = {
  ...BASE,
  name: 'otel.noemata_rollup_spans_by_pod__0123abcd',
  declaration: `${FILE}#by_pod_1m`,
  hash: '0123abcd'.padEnd(64, 'f'),
  state: 'backfilling',
  cutoverMs: Date.UTC(2026, 0, 1, 0, 1),
  covered: { fromMs: Date.UTC(2025, 11, 30), toMs: Date.UTC(2026, 0, 1, 0, 1) },
  shape: {
    grainMs: 60_000,
    dimensions: [
      { name: 'ServiceName', sql: 'ServiceName' },
      { name: 'pod', sql: "ResourceAttributes['k8s.pod.name']" },
    ],
    measures: ['Errors', 'Requests'],
    from: null,
    stable: 'otel.noemata_rollup_spans_by_pod',
    materializedView: 'otel.noemata_rollup_spans_by_pod__0123abcd_mv',
    retentionMs: 30 * 86_400_000,
    definition: {
      timestamp: 'Timestamp',
      dimensions: [
        { name: 'ServiceName', sql: 'ServiceName' },
        { name: 'pod', sql: "ResourceAttributes['k8s.pod.name']" },
      ],
      where: ["StatusCode != ''"],
      states: [
        { name: 'Requests__0', sql: 'sumSimpleState(toUInt64(1))', merge: '{"simple":"sum"}' },
      ],
    },
  },
  readyAtMs: null,
};

/** One resource of each kind, sorted by name. */
const LEDGER: TableLedger = {
  resources: [{ column: COLUMN }, { index: INDEX }, { projection: PROJECTION }, { rollup: ROLLUP }],
};

function apply(ledger: TableLedger, ...changes: LedgerChange[]): TableLedger {
  return changes.reduce((next, change) => applyLedgerChange(next, change, NOW), ledger);
}

/** The resource `name` of `ledger`. */
function resourceOf(ledger: TableLedger, name: string): LedgerResource | undefined {
  return ledger.resources.find((resource) => ledgerResourceFields(resource).name === name);
}

describe('the ledger file', () => {
  it('builds one ledger path per physical table', () => {
    expect({
      path: ledgerPath(TABLE),
      table: ledgerTableOf(ledgerPath(TABLE)),
      other: ledgerTableOf('.shared/deployment/head.json'),
    }).toEqual({
      path: '.shared/resources/otel.otel_traces.json',
      table: TABLE,
      other: null,
    });
  });

  it('round-trips each resource kind with snake_case fields and reads the source from its path', () => {
    const text = serializeTableLedger(LEDGER);
    expect(JSON.parse(text)).toMatchInlineSnapshot(`
      {
        "format": 3,
        "resources": [
          {
            "column": {
              "created_at_ms": 1767225600000,
              "declaration": "@frames/acceleration/o'brien.resources.json#pod",
              "expression": "ResourceAttributes['k8s.pod.name']",
              "frame_id": "services/checkout",
              "materialized_at_ms": 1767225900000,
              "name": "__nm_1111aaaa",
              "retain_until_ms": null,
              "retired_at_ms": null,
              "type": "LowCardinality(String)",
            },
          },
          {
            "index": {
              "created_at_ms": 1767225600000,
              "declaration": "@frames/acceleration/o'brien.resources.json#pod_filter",
              "expression": "__nm_1111aaaa",
              "frame_id": "services/checkout",
              "materialized_at_ms": null,
              "name": "__nm_2222bbbb",
              "retain_until_ms": 1767916800000,
              "retired_at_ms": 1767312000000,
              "type": "bloom_filter(0.01)",
            },
          },
          {
            "projection": {
              "columns": [
                "Duration",
                "ServiceName",
              ],
              "created_at_ms": 1767225600000,
              "declaration": "@frames/acceleration/o'brien.resources.json#by_pod",
              "frame_id": "services/checkout",
              "materialized_at_ms": null,
              "name": "__nm_3333cccc",
              "order_by": [
                "__nm_1111aaaa",
                "Timestamp",
              ],
              "retain_until_ms": null,
              "retired_at_ms": null,
            },
          },
          {
            "rollup": {
              "covered": {
                "from_ms": 1767052800000,
                "to_ms": 1767225660000,
              },
              "created_at_ms": 1767225600000,
              "cutover_ms": 1767225660000,
              "declaration": "@frames/acceleration/o'brien.resources.json#by_pod_1m",
              "frame_id": "services/checkout",
              "hash": "0123abcdffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
              "name": "otel.noemata_rollup_spans_by_pod__0123abcd",
              "ready_at_ms": null,
              "retain_until_ms": null,
              "retired_at_ms": null,
              "shape": {
                "definition": {
                  "dimensions": [
                    {
                      "name": "ServiceName",
                      "sql": "ServiceName",
                    },
                    {
                      "name": "pod",
                      "sql": "ResourceAttributes['k8s.pod.name']",
                    },
                  ],
                  "states": [
                    {
                      "merge": "{"simple":"sum"}",
                      "name": "Requests__0",
                      "sql": "sumSimpleState(toUInt64(1))",
                    },
                  ],
                  "timestamp": "Timestamp",
                  "where": [
                    "StatusCode != ''",
                  ],
                },
                "dimensions": [
                  {
                    "name": "ServiceName",
                    "sql": "ServiceName",
                  },
                  {
                    "name": "pod",
                    "sql": "ResourceAttributes['k8s.pod.name']",
                  },
                ],
                "from": null,
                "grain_ms": 60000,
                "materialized_view": "otel.noemata_rollup_spans_by_pod__0123abcd_mv",
                "measures": [
                  "Errors",
                  "Requests",
                ],
                "retention_ms": 2592000000,
                "stable": "otel.noemata_rollup_spans_by_pod",
              },
              "state": "backfilling",
            },
          },
        ],
      }
    `);
    expect(deserializeTableLedger(TABLE, text)).toEqual(LEDGER);
  });

  it('separates ledger rollups from accelerators', () => {
    expect({
      rollups: ledgerRollups(LEDGER).map(({ name }) => name),
      accelerators: ledgerAccelerators(LEDGER).map(
        (accelerator) => ledgerResourceFields(accelerator).name,
      ),
    }).toEqual({
      rollups: [ROLLUP.name],
      accelerators: [COLUMN.name, INDEX.name, PROJECTION.name],
    });
  });

  it('rejects an unsupported ledger format', () => {
    expect(() =>
      deserializeTableLedger(TABLE, '{"format":1,"rollups":[],"accelerators":[]}'),
    ).toThrow(LedgerFormatError);
  });
});

describe('applyLedgerChange', () => {
  it('records resources by name and replaces duplicate names', () => {
    const recorded = apply(
      EMPTY_TABLE_LEDGER,
      { record: { rollup: ROLLUP } },
      { record: { index: INDEX } },
      { record: { column: COLUMN } },
      { record: { index: { ...INDEX, type: 'set(100)' } } },
    );
    expect(recorded).toEqual({
      resources: [
        { column: COLUMN },
        { index: { ...INDEX, type: 'set(100)' } },
        { rollup: ROLLUP },
      ],
    });
  });

  it('records rollup cutover and backfill progress', () => {
    const creating: LedgerRollup = { ...ROLLUP, state: 'creating', cutoverMs: null, covered: null };
    const cutover = Date.UTC(2026, 0, 2);
    const ledger = apply(
      { resources: [{ rollup: creating }] },
      {
        update: {
          name: ROLLUP.name,
          update: {
            state: 'backfilling',
            cutoverMs: cutover,
            covered: { fromMs: cutover, toMs: cutover },
          },
        },
      },
      { update: { name: ROLLUP.name, update: { coveredFromMs: Date.UTC(2026, 0, 1) } } },
      {
        update: {
          name: ROLLUP.name,
          update: { coveredFromMs: Date.UTC(2025, 11, 31), state: 'ready', readyAt: 'now' },
        },
      },
    );
    expect(ledger).toEqual({
      resources: [
        {
          rollup: {
            ...creating,
            state: 'ready',
            cutoverMs: cutover,
            covered: { fromMs: Date.UTC(2025, 11, 31), toMs: cutover },
            readyAtMs: NOW,
          },
        },
      ],
    });
  });

  it('replaces the shape of a rollup', () => {
    const shape = { ...ROLLUP.shape, retentionMs: null };
    expect(
      resourceOf(apply(LEDGER, { update: { name: ROLLUP.name, update: { shape } } }), ROLLUP.name),
    ).toEqual({ rollup: { ...ROLLUP, shape } });
  });

  it('ignores a rollup update for an accelerator or a missing name', () => {
    expect(
      apply(
        LEDGER,
        { update: { name: COLUMN.name, update: { state: 'ready' } } },
        { update: { name: 'otel.other', update: { state: 'ready' } } },
      ),
    ).toEqual(LEDGER);
  });

  it('records accelerator materialization and leaves rollup records unchanged', () => {
    const materialized = apply(
      LEDGER,
      { materialized: { name: PROJECTION.name } },
      { materialized: { name: ROLLUP.name } },
    );
    expect(materialized).toEqual({
      resources: [
        { column: COLUMN },
        { index: INDEX },
        { projection: { ...PROJECTION, materializedAtMs: NOW } },
        { rollup: ROLLUP },
      ],
    });
  });

  it('updates the declaration that owns a resource', () => {
    const owner = {
      declaration: '@frames/acceleration/moved.resources.json#by_pod',
      frameId: 'services',
    };
    const owned = apply(
      LEDGER,
      { own: { name: COLUMN.name, ...owner } },
      { own: { name: ROLLUP.name, ...owner } },
    );
    expect(owned).toEqual({
      resources: [
        { column: { ...COLUMN, ...owner } },
        { index: INDEX },
        { projection: PROJECTION },
        { rollup: { ...ROLLUP, ...owner } },
      ],
    });
  });

  it('retires resources and clears retirement when reinstating them', () => {
    const retired = apply(
      LEDGER,
      { retire: { name: COLUMN.name, retainMs: 1000 } },
      { retire: { name: ROLLUP.name, retainMs: 1000 } },
    );
    const retirement = { retiredAtMs: NOW, retainUntilMs: NOW + 1000 };
    expect(retired).toEqual({
      resources: [
        { column: { ...COLUMN, ...retirement } },
        { index: INDEX },
        { projection: PROJECTION },
        { rollup: { ...ROLLUP, ...retirement, state: 'retired' } },
      ],
    });
    expect(
      apply(
        retired,
        { reinstate: { name: COLUMN.name } },
        { reinstate: { name: INDEX.name } },
        { reinstate: { name: ROLLUP.name } },
      ),
    ).toEqual({
      resources: [
        { column: COLUMN },
        { index: { ...INDEX, retiredAtMs: null, retainUntilMs: null } },
        { projection: PROJECTION },
        { rollup: ROLLUP },
      ],
    });
  });

  it('reinstates a rollup as ready when its backfill completed before it was retired', () => {
    const ready: LedgerRollup = { ...ROLLUP, state: 'ready', readyAtMs: CREATED };
    const reinstated = apply(
      { resources: [{ rollup: ready }] },
      { retire: { name: ROLLUP.name, retainMs: 1000 } },
      { reinstate: { name: ROLLUP.name } },
    );
    expect(reinstated).toEqual({ resources: [{ rollup: ready }] });
  });

  it('keeps an invalidated rollup backfilling after reinstatement', () => {
    const ready: LedgerRollup = {
      ...ROLLUP,
      state: 'ready',
      cutoverMs: CREATED,
      covered: { fromMs: CREATED - 1000, toMs: CREATED },
      readyAtMs: CREATED,
    };
    const invalidated = apply(
      { resources: [{ column: COLUMN }, { rollup: ready }] },
      { retire: { name: ROLLUP.name, retainMs: 1000 } },
      { invalidate: { name: ROLLUP.name } },
      { invalidate: { name: COLUMN.name } },
    );
    expect(invalidated).toEqual({
      resources: [
        { column: COLUMN },
        {
          rollup: {
            ...ready,
            state: 'retired',
            cutoverMs: null,
            covered: null,
            readyAtMs: null,
            retiredAtMs: NOW,
            retainUntilMs: NOW + 1000,
          },
        },
      ],
    });
    expect(
      ledgerRollups(apply(invalidated, { reinstate: { name: ROLLUP.name } })).map(
        (rollup) => rollup.state,
      ),
    ).toEqual(['backfilling']);
  });

  it('removes a resource by name', () => {
    expect(
      apply(LEDGER, { remove: { name: INDEX.name } }, { remove: { name: ROLLUP.name } }),
    ).toEqual({ resources: [{ column: COLUMN }, { projection: PROJECTION }] });
  });
});

describe('describeLedgerChange', () => {
  it('describes each change', () => {
    const changes: LedgerChange[] = [
      { record: { column: COLUMN } },
      { record: { rollup: { ...ROLLUP, state: 'creating' } } },
      {
        update: {
          name: ROLLUP.name,
          update: { state: 'backfilling', cutoverMs: Date.UTC(2026, 0, 2) },
        },
      },
      { update: { name: ROLLUP.name, update: { shape: ROLLUP.shape } } },
      { materialized: { name: COLUMN.name } },
      { own: { name: COLUMN.name, declaration: `${FILE}#pod`, frameId: 'services' } },
      { retire: { name: COLUMN.name, retainMs: 1000 } },
      { reinstate: { name: COLUMN.name } },
      { invalidate: { name: ROLLUP.name } },
      { remove: { name: COLUMN.name } },
    ];
    expect(changes.map((change) => describeLedgerChange(TABLE, change))).toMatchInlineSnapshot(`
      [
        "Record the column __nm_1111aaaa as installed in the ledger of otel.otel_traces",
        "Record otel.noemata_rollup_spans_by_pod__0123abcd as creating in the ledger of otel.otel_traces",
        "Record state backfilling and the cutover 2026-01-02T00:00:00.000Z for otel.noemata_rollup_spans_by_pod__0123abcd in the ledger of otel.otel_traces",
        "Record the retention of 2592000000 ms for otel.noemata_rollup_spans_by_pod__0123abcd in the ledger of otel.otel_traces",
        "Record the materialization of __nm_1111aaaa in the ledger of otel.otel_traces",
        "Record @frames/acceleration/o'brien.resources.json#pod of frame services as the declaration of __nm_1111aaaa in the ledger of otel.otel_traces",
        "Retire __nm_1111aaaa in the ledger of otel.otel_traces",
        "Remove the retirement of __nm_1111aaaa in the ledger of otel.otel_traces",
        "Clear rollup progress for otel.noemata_rollup_spans_by_pod__0123abcd in the ledger of otel.otel_traces",
        "Remove __nm_1111aaaa in the ledger of otel.otel_traces",
      ]
    `);
  });
});
