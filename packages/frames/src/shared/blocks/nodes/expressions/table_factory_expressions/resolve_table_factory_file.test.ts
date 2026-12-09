import { expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';

test('a parsed document holds workspace paths for its table factory files', () => {
  const document = MergedDocument.fromText(
    pageDocumentKind,
    `{
  "title": "Test",
  "page": {
    "@block/context": {
      "extend": {
        "short": { "@expr/from_csv": "./prices.csv" },
        "bare": { "@expr/from_json": "prices.json" },
        "expanded": { "@expr/from_arrow": { "file": "../shared/prices.arrow" } },
        "absolute": { "@expr/from_csv": "@frames/@opentelemetry/prices.csv" },
        "escaping": { "@expr/from_csv": "../../prices.csv" },
        "computed": { "@expr/from_csv": { "@expr/context": "file" } }
      },
      "block": { "@block/text": { "text": "CSV" } }
    }
  }
}`,
    { path: '@frames/dash/index.page.json', cached: testInterning.cached },
  );
  const page = document.definition.page;
  if (!('@block/context' in page) || !page['@block/context']?.extend) {
    throw new Error('Expected the page context to extend values.');
  }

  expect(page['@block/context'].extend).toEqual({
    short: { '@expr/from_csv': '@frames/dash/prices.csv' },
    bare: { '@expr/from_json': '@frames/dash/prices.json' },
    expanded: { '@expr/from_arrow': { file: '@frames/shared/prices.arrow' } },
    absolute: { '@expr/from_csv': '@frames/@opentelemetry/prices.csv' },
    escaping: { '@expr/from_csv': '../../prices.csv' },
    computed: { '@expr/from_csv': { '@expr/context': 'file' } },
  });
});
