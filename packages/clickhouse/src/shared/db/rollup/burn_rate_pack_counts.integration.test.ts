import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { frameDocumentKind } from '@noemata/frames/shared/document/frame_document_kind.ts';
import { isViewMeasure } from '@noemata/frames-schema/view/measure/measure.ts';
import { MergedDocument } from '@noemata/frames/shared/document/merged_document.ts';
import { createTestClient } from '../../testing/test_client.ts';

it('preserves trace error counts when protocol status attributes are missing', async () => {
  const path = new URL(
    '../../../../../integrations/opentelemetry/frames/views/traces.frame.json',
    import.meta.url,
  );
  const document = MergedDocument.fromText(frameDocumentKind, readFileSync(path, 'utf8'), {
    path: '@frames/@opentelemetry/views/traces.frame.json',
    cached: testInterning.cached,
  });
  const table = document.definition.view?.tables?.traces;
  if (table === undefined || !('table' in table)) {
    throw new Error('Expected the traces table');
  }
  const good = table.table.with?.EntryGoodRequestCount;
  const total = table.table.with?.EntryRequestCount;
  if (
    !isViewMeasure(good) ||
    !('counter' in good) ||
    !isViewMeasure(total) ||
    !('counter' in total)
  ) {
    throw new Error('Expected the entry availability counters');
  }
  const aliases = [
    'HttpStatusCode',
    'GrpcStatusCode',
    'IsError',
    'IsServerSpan',
    'IsConsumerSpan',
    'IsRootSpan',
    'IsEntrySpan',
  ].map((name) => {
    const scalar = table.table.with?.[name];
    if (typeof scalar === 'string') {
      return `(${scalar}) AS ${name}`;
    }
    if (scalar !== undefined && 'value' in scalar) {
      return `(${scalar.value.expression}) AS ${name}`;
    }
    throw new Error(`Expected the ${name} scalar expression`);
  });
  const client = createTestClient();
  const lifetime = new AbortController();
  try {
    const result = await client.query({
      query: `WITH ${aliases.join(', ')}
        SELECT Population,
          sumIf(${good.counter.value}, ${good.counter.where}) AS Good,
          sumIf(${total.counter.value}, ${total.counter.where}) AS Total,
          Total - Good AS Bad,
          countIf(IsEntrySpan AND IsError) AS ErrorCount
        FROM values('Population String, StatusCode String, ParentSpanId String,
          SpanKind String, SpanAttributes Map(String, String)',
          ('healthy', 'Ok', 'parent', 'Server', map('http.response.status_code', '200')),
          ('healthy', 'Ok', 'parent', 'SPAN_KIND_SERVER', map('http.status_code', '200')),
          ('healthy', 'Ok', 'parent', 'Server', map('http.response.status_code', '404')),
          ('healthy', 'Ok', 'parent', 'Server', map('rpc.grpc.status_code', '0')),
          ('healthy', 'Ok', 'parent', 'Consumer', map()),
          ('healthy', '', 'parent', 'SPAN_KIND_CONSUMER', map()),
          ('healthy', 'Unset', '', 'Internal', map()),
          ('healthy', 'Ok', 'parent', 'Server', map('http.response.status_code', 'invalid')),
          ('failed', 'Error', 'parent', 'Server', map()),
          ('failed', 'Ok', 'parent', 'Server', map('http.response.status_code', '500')),
          ('failed', 'Ok', 'parent', 'Consumer', map('rpc.grpc.status_code', '13')),
          ('failed', 'ERROR', '', 'Internal', map('http.response.status_code', '200', 'rpc.grpc.status_code', '0')),
          ('non_entry', 'Ok', 'parent', 'Client', map()),
          ('non_entry', 'Error', 'parent', 'Internal', map()))
        GROUP BY Population ORDER BY Population`,
      format: 'JSONEachRow',
      abort_signal: lifetime.signal,
    });
    expect(await result.json()).toEqual([
      { Population: 'failed', Good: 0, Total: 4, Bad: 4, ErrorCount: 4 },
      { Population: 'healthy', Good: 8, Total: 8, Bad: 0, ErrorCount: 0 },
      { Population: 'non_entry', Good: 0, Total: 0, Bad: 0, ErrorCount: 0 },
    ]);
  } finally {
    lifetime.abort();
    await client.close();
  }
});
