import { firstValueFrom, Subject } from 'rxjs';
import { expect, test, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { Table } from '@noemata/table/table.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import { templatesDocumentKind } from '../../../../templates/templates_document_kind.ts';
import { contextDocument } from '../../../../templates/template_registry.ts';
import { frameRuntimeResolver } from '../../testing/frame_runtime_resolver.ts';
import { createMockFrameRuntime } from '../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../testing/create_test_engine.ts';
import type { RootFrame } from '../../../runtime/db_runtime_context.ts';
import {
  recordingFrameResolver,
  serializeTable,
  tableProbe,
} from './table_factory_expression_test_util.ts';
import type { TableFactoryExpressionFileError } from './table_factory_expression_errors.ts';
import { readTableFactoryFile } from './read_table_factory_file.ts';

test('wraps workspace read failures with the path', async () => {
  const runtime = createMockFrameRuntime();
  const cause = new Error('missing');
  const frameResolver = {
    ...frameRuntimeResolver(runtime),
    readFile: () => Promise.reject(cause),
  };

  const result = firstValueFrom(
    readTableFactoryFile(
      { frameResolver, rootFrame: undefined },
      '@expr/from_csv',
      '@frames/dash/missing.csv',
    ),
  );
  await expect(result).rejects.toMatchObject({
    name: 'TableFactoryExpressionFileError',
    message: '@expr/from_csv: cannot read file "@frames/dash/missing.csv"',
    cause,
  } satisfies Partial<TableFactoryExpressionFileError>);
});

test('rejects a relative file computed by an expression', () => {
  const runtime = createMockFrameRuntime();
  const { frameResolver, reads } = recordingFrameResolver(runtime, { string: 'value\n1\n' });

  expect(() =>
    readTableFactoryFile({ frameResolver, rootFrame: undefined }, '@expr/from_csv', './prices.csv'),
  ).toThrow('file "./prices.csv" is not a workspace path');
  expect(reads).toEqual([]);
});

test('refuses a file in a local directory for a render with a shared root', async () => {
  const runtime = createMockFrameRuntime();
  const { frameResolver, reads } = recordingFrameResolver(runtime, { string: 'value\n1\n' });
  const root = (local: boolean): RootFrame => ({ route: null, pageId: 'dash', local });
  const read = (rootFrame: RootFrame | undefined, file: string) =>
    firstValueFrom(readTableFactoryFile({ frameResolver, rootFrame }, '@expr/from_csv', file));

  expect(() => read(root(false), '@frames/dash/.local/prices.csv')).toThrow(
    expect.objectContaining({
      name: 'TableFactoryExpressionFileError',
      message: '@expr/from_csv: cannot read file "@frames/dash/.local/prices.csv"',
      cause: expect.objectContaining({
        message:
          'Shared definition "dash" references machine-local dependency "@frames/dash/.local/prices.csv"',
      }),
    }),
  );
  expect(reads).toEqual([]);

  // Local roots may read local files. Shared roots may read shared files only.
  await read(root(true), '@frames/dash/.local/prices.csv');
  await read(root(false), '@frames/dash/prices.csv');
  expect(reads).toEqual(['@frames/dash/.local/prices.csv', '@frames/dash/prices.csv']);
});

test('a relative file inside a template resolves against the template file', async () => {
  const pageDocument = MergedDocument.fromText(
    pageDocumentKind,
    `{
  "title": "Test",
  "page": { "@block/use": "@frames/shared/cards.templates.json#/block/prices" }
}`,
    { path: '@frames/dash/index.page.json', cached: testInterning.cached },
  );
  const templatesDocument = MergedDocument.fromText(
    templatesDocumentKind,
    `{
  "templates": {
    "blocks": {
      "prices": {
        "reference": {
          "@block/context": {
            "extend": {
              "result": {
                "@expr/filter": {
                  "from": { "@expr/from_csv": "./prices.csv" },
                  "where": "value > 0"
                }
              }
            },
            "block": { "@block/probe": {} }
          }
        }
      }
    }
  }
}`,
    { path: '@frames/shared/cards.templates.json', cached: testInterning.cached },
  );
  const runtime = createMockFrameRuntime({
    document: pageDocument,
    contextDocuments: [
      contextDocument(
        '@frames/shared/cards.templates.json',
        templatesDocument.definition.templates,
        templatesDocument,
      ),
    ],
  });
  const { frameResolver, reads } = recordingFrameResolver(runtime, { string: 'value\n1\n' });
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture) },
    undefined,
    undefined,
    runtime,
    frameResolver,
  );

  const snapshot = await renderAndSettle(engine, pageDocument.definition.page as never);

  expect(snapshot.errorCount).toBe(0);
  expect([...new Set(reads)]).toEqual(['@frames/shared/prices.csv']);
  expect(serializeTable(capture.table)).toEqual([{ value: 1 }]);

  engine.dispose();
});

test('reads the file again when its contents change and updates the table', async () => {
  const runtime = createMockFrameRuntime();
  const changes = new Subject<ReadonlySet<string>>();
  let csv = 'price\n1\n';
  const capture: { table?: Table } = {};
  const engine = await createTestEngine(
    { '@block/probe': tableProbe(capture) },
    undefined,
    undefined,
    runtime,
    {
      ...frameRuntimeResolver(runtime),
      fileChanges$: changes,
      readFile: async () => ({ string: csv }),
    },
  );
  await renderAndSettle(engine, {
    '@block/context': {
      extend: { result: { '@expr/from_csv': '@frames/dash/prices.csv' } },
      block: { '@block/probe': {} },
    },
  });
  expect(serializeTable(capture.table)).toEqual([{ price: 1 }]);

  csv = 'price\n2\n';
  changes.next(new Set(['@frames/dash/prices.csv']));

  await vi.waitFor(() => expect(serializeTable(capture.table)).toEqual([{ price: 2 }]));
  engine.dispose();
});
