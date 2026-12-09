import { describe, expect, test } from 'vitest';
import type { Table } from '@noemata/table/table.ts';
import type { FromCSVInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_csv/from_csv_schema.ts';
import { pageDocumentKind } from '../../../../../document/page_document_kind.ts';
import { frameRuntimeResolver } from '../../../testing/frame_runtime_resolver.ts';
import { applyOverlay, pageOverlay } from '../../../../../override/apply_overlay.ts';
import { createMockFrameRuntime } from '../../../testing/create_mock_db_runtime.ts';
import { createTestEngine, renderAndSettle } from '../../../testing/create_test_engine.ts';
import {
  errorMessages,
  renderTableFactoryFile,
  serializeTable,
  tableProbe,
} from '../table_factory_expression_test_util.ts';
import { documentFromDefinition } from '../../../../../testing/document_from_definition.ts';

describe('@expr/from_csv', () => {
  test.each(['overrides', 'local'] as const)(
    'resolves a file relative to a %s overlay',
    async (layer) => {
      const base = documentFromDefinition(
        pageDocumentKind,
        { title: 'Test', page: { '@block/text': { text: 'base' } } },
        { path: '@frames/dash/index.page.json' },
      );
      const merged = applyOverlay(
        pageOverlay,
        base,
        JSON.stringify({
          page: {
            '@block/context': {
              extend: {
                result: {
                  '@expr/from_csv': {
                    file: './data.csv',
                    columns: [{}, { type: { struct: { value: 'int32' } } }],
                  },
                },
              },
              block: { '@block/text': { text: layer } },
            },
          },
        }),
        `@frames/dash/index.page.${layer}.json`,
      );
      const reads: string[] = [];
      const runtime = createMockFrameRuntime({ document: merged });
      const frameResolver = {
        ...frameRuntimeResolver(runtime),
        readFile: async (path: string) => {
          reads.push(path);
          return { string: 'foo,bar\na,"{""value"":1}"\nb,"{""value"":2}"\n' } as const;
        },
      };
      const capture: { table?: Table } = {};
      const engine = await createTestEngine(
        { '@block/probe': tableProbe(capture) },
        undefined,
        undefined,
        runtime,
        frameResolver,
      );
      const page = merged.definition.page;
      if (!('@block/context' in page) || !page['@block/context']?.extend) {
        throw new Error(`Expected the ${layer} overlay context to extend a result.`);
      }
      await renderAndSettle(engine, {
        '@block/context': {
          extend: { result: page['@block/context'].extend.result },
          block: { '@block/probe': {} },
        },
      });
      expect({ reads, rows: serializeTable(capture.table) }).toEqual({
        reads: ['@frames/dash/data.csv'],
        rows: [
          { foo: 'a', bar: { value: 1 } },
          { foo: 'b', bar: { value: 2 } },
        ],
      });
      engine.dispose();
    },
  );

  test.each([
    {
      name: 'binary columns',
      input: { file: './data.csv', columns: [{ type: 'binary' as const }] },
      csv: 'value\nabc\n',
      message: 'binary Arrow types are not supported for CSV input',
    },
    {
      name: 'duplicate output names',
      input: { file: './data.csv', columns: [{ name: 'value' }, { name: 'value' }] },
      csv: 'first,second\n1,2\n',
      message: 'output column name "value" is duplicated',
    },
  ])('rejects $name', async ({ input, csv, message }) => {
    const { snapshot } = await renderCSV(input, csv);
    expect(snapshot.errorCount).toBe(1);
    expect(errorMessages(snapshot.root?.error).some((text) => text.includes(message))).toBe(true);
  });

  test('preserves explicitly typed 64-bit integers and decimals', async () => {
    const { snapshot, table } = await renderCSV(
      {
        file: './data.csv',
        columns: [{ type: 'int64' }, { type: { decimal128: { precision: 18, scale: 2 } } }],
      },
      'integer,decimal\n9007199254740993,1234.56\n',
    );
    expect({ errors: snapshot.errorCount, rows: serializeTable(table) }).toEqual({
      errors: 0,
      rows: [{ integer: 9007199254740993n, decimal: 1234.56 }],
    });
  });
});

function renderCSV(input: FromCSVInput, csv: string) {
  return renderTableFactoryFile({ '@expr/from_csv': input }, csv);
}
