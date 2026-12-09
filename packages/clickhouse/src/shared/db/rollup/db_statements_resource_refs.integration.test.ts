import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import type { ResourceUse } from '@noemata/db/resources/resource_use.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../../testing/test_client.ts';

const ACCELERATION = '@frames/@noemata/views/db_statements/acceleration.resources.json';
const COLUMNS = '@frames/@noemata/views/spans/acceleration.resources.json';

it('names the declaring entry of each rollup and stored column a statement read', async () => {
  const path = new URL(
    '../../../../../integrations/noemata/frames/views/db_statements.frame.json',
    import.meta.url,
  );
  const document = MergedDocument.fromText(frameDocumentKind, readFileSync(path, 'utf8'), {
    path: '@frames/@noemata/views/db_statements.frame.json',
    cached: testInterning.cached,
  });
  const table = document.definition.view?.tables?.db_statements;
  const scalar =
    table !== undefined && 'table' in table ? table.table.with?.ResourceRefs : undefined;
  if (scalar === undefined || typeof scalar === 'string' || !('value' in scalar)) {
    throw new Error('Expected the ResourceRefs scalar');
  }
  const owner = (declaration: string) => ({
    declaration,
    frame_id: '@noemata/views/db_statements',
  });
  const uses: ResourceUse[] = [
    {
      rollup: {
        table: 'noemata_rollup_statement_costs_1h',
        name: 'statement_costs/1h',
        grainMs: 3_600_000,
        owner: owner(`${ACCELERATION}#statement_costs/1h`),
        edges: 'none',
      },
    },
    {
      rollup: {
        table: 'noemata_rollup_statement_costs_5m',
        name: 'statement_costs/5m',
        grainMs: 300_000,
        owner: owner(`${ACCELERATION}#statement_costs/5m`),
        edges: 'both',
      },
    },
    { skipped_rollup: { name: 'statement_plans/1h', code: 'grain', reason: 'coarser grain' } },
    {
      stored_column: {
        table: 'otel_traces',
        column: 'noemata_db_plan_key',
        owner: owner(`${COLUMNS}#plan_key`),
      },
    },
    { stored_column: { table: 'otel_traces', column: 'unowned', owner: null } },
  ];
  const client = createTestClient();
  const lifetime = new AbortController();
  try {
    const result = await client.query({
      query: `SELECT ${scalar.value.expression} AS ResourceRefs
        FROM (SELECT map('noemata.db.resources', {resources:String}) AS SpanAttributes)`,
      query_params: { resources: JSON.stringify(uses) },
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await result.json()).toEqual([
      { ResourceRefs: [`${ACCELERATION}#statement_costs`, `${COLUMNS}#plan_key`] },
    ]);
  } finally {
    lifetime.abort();
    await client.close();
  }
});
