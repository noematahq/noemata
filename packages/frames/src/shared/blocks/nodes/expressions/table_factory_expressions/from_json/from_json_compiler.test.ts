import { describe, expect, test } from 'vitest';
import type { FromJSONInput } from '@noemata/frames-schema/blocks/nodes/expressions/table_factory_expressions/from_json/from_json_schema.ts';
import {
  errorMessages,
  renderTableFactoryFile,
  serializeTable,
} from '../table_factory_expression_test_util.ts';

function renderJSON(input: FromJSONInput, contents: string) {
  return renderTableFactoryFile({ '@expr/from_json': input }, contents);
}

describe('@expr/from_json', () => {
  test('reads a file as one json-typed cell, resolved relative to the authoring document', async () => {
    const { reads, table } = await renderJSON(
      './detectors.workflows.json',
      '{"workflows":{"a":{"enabled":false}}}',
    );
    expect({ reads, rows: serializeTable(table) }).toEqual({
      reads: ['@frames/dash/detectors.workflows.json'],
      rows: [{ value: { workflows: { a: { enabled: false } } } }],
    });
    expect(table?.columnMeta.value?.codec).toBe('json');
    expect(table?.numRows).toBe(1);
  });

  test('names the column, and keeps an array document as one cell', async () => {
    const { table } = await renderJSON({ file: './list.json', column: 'doc' }, '[1, 2, 3]');
    expect(serializeTable(table)).toEqual([{ doc: [1, 2, 3] }]);
  });

  test('rejects a file that is not JSON', async () => {
    const { snapshot } = await renderJSON('./broken.json', '{not json');
    expect(snapshot.errorCount).toBe(1);
    expect(
      errorMessages(snapshot.root?.error).some((text) =>
        text.includes('cannot parse file "@frames/dash/broken.json" as JSON'),
      ),
    ).toBe(true);
  });
});
