import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { HostWorkingDirectory } from '@noemata/cwd/host/working_directory';
import {
  EMPTY_TABLE_LEDGER,
  type LedgerChange,
  ledgerResourceFields,
  type LedgerIndex,
  type TableLedger,
} from './resource_ledger.ts';
import { fileResourceLedger, resourceLedgerLayers } from './resource_ledger_store.ts';

const signal = new AbortController().signal;

const ACCELERATOR: LedgerIndex = {
  source: 'otel.otel_logs',
  name: '__nm_pod',
  declaration: '@frames/acceleration/otel.resources.json#pod',
  frameId: '@opentelemetry/views/logs',
  createdAtMs: 0,
  retiredAtMs: null,
  retainUntilMs: null,
  expression: '__nm_785a2d24',
  type: 'bloom_filter(0.01)',
  materializedAtMs: null,
};

/** Creates a ledger change for installing `accelerator`. */
function installed(accelerator: LedgerIndex): LedgerChange {
  return { record: { index: accelerator } };
}

describe('fileResourceLedger', () => {
  let root: string;
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'resource-ledger-store-'));
  });
  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  it('stores one ledger file per physical table and deletes it when empty', async () => {
    const ledger = fileResourceLedger({
      layers: resourceLedgerLayers(new HostWorkingDirectory({ cwd: root })),
      database: 'default',
      signal,
    });
    const [empty] = await ledger.read(['otel.otel_logs'], signal);
    await ledger.change('otel.otel_logs', [installed(ACCELERATOR)], 0, signal);
    await ledger.change(
      'otel_traces',
      [installed({ ...ACCELERATOR, source: 'otel_traces' })],
      0,
      signal,
    );
    const written = {
      tables: await ledger.tables(signal),
      logs: (await ledger.read(['otel.otel_logs'], signal))[0],
      file: JSON.parse(await readFile(join(root, '.shared/resources/otel.otel_logs.json'), 'utf8')),
    };
    await ledger.change('otel_traces', [{ remove: { name: '__nm_pod' } }], 0, signal);

    expect({ empty, ...written, after: await ledger.tables(signal) }).toEqual({
      empty: EMPTY_TABLE_LEDGER,
      tables: ['default.otel_traces', 'otel.otel_logs'],
      logs: { resources: [{ index: ACCELERATOR }] },
      file: {
        format: 3,
        resources: [
          {
            index: {
              name: '__nm_pod',
              declaration: '@frames/acceleration/otel.resources.json#pod',
              frame_id: '@opentelemetry/views/logs',
              created_at_ms: 0,
              retired_at_ms: null,
              retain_until_ms: null,
              expression: '__nm_785a2d24',
              type: 'bloom_filter(0.01)',
              materialized_at_ms: null,
            },
          },
        ],
      },
      after: ['otel.otel_logs'],
    });
  });

  it('reads the ledgers of several tables in one read of the layer', async () => {
    const [layer] = resourceLedgerLayers(new HostWorkingDirectory({ cwd: root }));
    const reads: string[][] = [];
    const read = layer!.read.bind(layer);
    layer!.read = (entries, readSignal) => {
      reads.push(entries.map(({ path }) => path));
      return read(entries, readSignal);
    };
    const ledger = fileResourceLedger({ layers: [layer!], database: 'default', signal });
    await ledger.change('otel.otel_logs', [installed(ACCELERATOR)], 0, signal);
    reads.length = 0;

    const ledgers = await ledger.read(['otel.otel_logs', 'otel_traces'], signal);
    expect({ ledgers, reads }).toEqual({
      ledgers: [{ resources: [{ index: ACCELERATOR }] }, EMPTY_TABLE_LEDGER],
      reads: [
        ['.shared/resources/otel.otel_logs.json', '.shared/resources/default.otel_traces.json'],
      ],
    });
  });

  it('names the file of a bare table with the default database, so both spellings share it and another default reads its own', async () => {
    const layers = resourceLedgerLayers(new HostWorkingDirectory({ cwd: root }));
    const ledger = fileResourceLedger({ layers, database: 'default', signal });
    const other = fileResourceLedger({ layers, database: 'other', signal });
    await ledger.change('otel_logs', [installed(ACCELERATOR)], 0, signal);
    await ledger.change(
      'default.otel_logs',
      [installed({ ...ACCELERATOR, name: '__nm_node' })],
      0,
      signal,
    );
    const names = (list: readonly TableLedger[]) =>
      list.map(({ resources }) => resources.map((resource) => ledgerResourceFields(resource).name));
    expect({
      tables: await ledger.tables(signal),
      read: names(await ledger.read(['otel_logs', 'default.otel_logs'], signal)),
      other: names(await other.read(['otel_logs', 'default.otel_logs'], signal)),
    }).toEqual({
      tables: ['default.otel_logs'],
      read: [
        ['__nm_node', '__nm_pod'],
        ['__nm_node', '__nm_pod'],
      ],
      other: [[], ['__nm_node', '__nm_pod']],
    });
  });
});
