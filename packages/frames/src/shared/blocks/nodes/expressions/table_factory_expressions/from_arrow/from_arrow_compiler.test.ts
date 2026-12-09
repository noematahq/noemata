import { tableFromArrays, tableToIPC } from '@uwdata/flechette';
import { expect, test } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import { pageDocumentKind } from '../../../../../document/page_document_kind.ts';
import { frameRuntimeResolver } from '../../../testing/frame_runtime_resolver.ts';
import { createMockFrameRuntime } from '../../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../../testing/create_test_engine.ts';
import { serializeTable, tableProbe } from '../table_factory_expression_test_util.ts';
import { documentFromDefinition } from '../../../../../testing/document_from_definition.ts';

test.each([
  // Both forms read 64-bit integers as `bigint`, like a database read.
  ['by its file object', { '@expr/from_arrow': { file: './data.arrow' } }],
  ['by its shorthand', { '@expr/from_arrow': './data.arrow' }],
])('@expr/from_arrow loads Arrow IPC %s', async (_name, expression) => {
  const document = documentFromDefinition(
    pageDocumentKind,
    {
      title: 'Test',
      page: {
        '@block/context': {
          extend: { result: expression },
          block: { '@block/text': { text: 'Arrow' } },
        },
      },
    },
    { path: '@frames/dash/index.page.json' },
  );
  const bytes = tableToIPC(tableFromArrays({ value: [1n] }), { format: 'file' })!;
  const runtime = createMockFrameRuntime({ document });
  const frameResolver = {
    ...frameRuntimeResolver(runtime),
    readFile: async () => ({ binary: bytes }) as const,
  };
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture) },
    undefined,
    undefined,
    runtime,
    frameResolver,
  );
  const page = document.definition.page;
  if (!('@block/context' in page) || !page['@block/context']?.extend) {
    throw new Error('Expected the page context to extend a result.');
  }
  await renderAndSettle(engine, {
    '@block/context': {
      extend: { result: page['@block/context'].extend.result },
      block: { '@block/probe': {} },
    },
  });
  expect(serializeTable(capture.table)).toEqual([{ value: 1n }]);
  engine.dispose();
});
