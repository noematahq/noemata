import { expect, test } from 'vitest';
import { q } from '@noemata/sql/query_node.ts';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import type { AnyQueryInputValue } from '@noemata/frames-schema/blocks/nodes/expressions/query/any_query_expression.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';
import { templatesDocumentKind } from '../../../../templates/templates_document_kind.ts';
import {
  definitionQueryNode,
  type AuthoredStructuredQueryNode,
} from './authored_structured_query_node.ts';
import { documentQueryDefinition, documentQueryNode } from './document_query_definition.ts';

const ambient = { timezone: 'UTC', roundTimerange: false } as const;

test('SQL text that a document authors as a query reads one definition, whose lowerings share one syntax', () => {
  const table = q.table();
  const text = 'SELECT 1 AS definition_text';
  const page = MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      page: {
        '@block/group': {
          children: [
            { '@block/text': { value: { '@expr/query': text } } },
            { '@block/text': { value: { '@expr/query': text } } },
          ],
        },
      },
    }),
    { path: '@frames/services/index.page.json', cached: table.cached },
  );
  const frame = { definition: page.definitionNode, contextDocuments: [] };
  const statements = () =>
    [...table.syntaxes()].filter((syntax) => syntax.position === 'statement').length;
  const lowered = (query: AuthoredStructuredQueryNode) =>
    query.lower(query.walk.reconstruct([]), ambient, testDialect).node;
  const defined = documentQueryNode(frame, '@expr/query', text);
  const first = lowered(defined);
  const stored = { statements: statements(), size: table.size };
  const undefinedText = documentQueryNode(frame, '@expr/query', 'SELECT 2 AS other_text');
  expect({
    definition:
      documentQueryDefinition(frame, '@expr/query', text) ===
      page.definitionNode.query('@expr/query', text),
    node: defined === definitionQueryNode(page.definitionNode.query('@expr/query', text)!),
    otherType: documentQueryDefinition(frame, '@expr/range_query', text),
    stored: stored.statements,
    lowersTwice: lowered(defined) === first,
    storesNothingMore: table.size === stored.size,
    undefinedLowersTwice: lowered(undefinedText) === lowered(undefinedText),
    undefinedStoresNothing: table.size === stored.size,
  }).toEqual({
    definition: true,
    node: true,
    otherType: undefined,
    stored: 1,
    lowersTwice: true,
    storesNothingMore: true,
    undefinedLowersTwice: false,
    undefinedStoresNothing: true,
  });
});

test('reads the definition a document of the frame built, and builds a query node for other inputs', () => {
  const page = MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      page: { '@block/text': { value: { '@expr/query': { from: 'spans', select: 'a' } } } },
    }),
    { path: '@frames/services/index.page.json', cached: testInterning.cached },
  );
  const templates = MergedDocument.fromText(
    templatesDocumentKind,
    JSON.stringify({
      templates: {
        expr: { rows: { reference: { '@expr/timeseries_query': { from: 'logs', select: 'b' } } } },
      },
    }),
    { path: '@frames/services/shared.templates.json', cached: testInterning.cached },
  );
  const frame = {
    definition: page.definitionNode,
    contextDocuments: [
      { fileId: templates.path, templates: templates.definition.templates, document: templates },
    ],
  };
  const input = (
    document: MergedDocument<'page_definition'> | MergedDocument<'templates_file_definition'>,
    pointer: string,
    type: string,
  ) =>
    (document.getFragment(pointer) as Record<string, Exclude<AnyQueryInputValue, string>>)[type]!;
  const pageInput = input(page, '/page/@block~1text/value', '@expr/query');
  const templateInput = input(
    templates,
    '/templates/expr/rows/reference',
    '@expr/timeseries_query',
  );
  const unauthored = { from: 'spans', select: 'a' };
  const pageDefinition = page.definitionNode.query('@expr/query', pageInput)!;
  expect({
    page: documentQueryDefinition(frame, '@expr/query', pageInput) === pageDefinition,
    pageFragment: pageDefinition.body === page.getFragment('/page/@block~1text/value'),
    template:
      documentQueryDefinition(frame, '@expr/timeseries_query', templateInput) ===
      templates.definitionNode.query('@expr/timeseries_query', templateInput),
    otherType: documentQueryDefinition(frame, '@expr/range_query', pageInput),
    unauthored: documentQueryDefinition(frame, '@expr/query', unauthored),
    text: documentQueryDefinition(frame, '@expr/query', 'SELECT 1'),
    pageNode:
      documentQueryNode(frame, '@expr/query', pageInput) === definitionQueryNode(pageDefinition),
    otherTypeNode: documentQueryNode(frame, '@expr/range_query', pageInput).body,
    unauthoredNode:
      documentQueryNode(frame, '@expr/query', unauthored) ===
      documentQueryNode(frame, '@expr/query', unauthored),
    textNode: documentQueryNode(frame, '@expr/query', 'SELECT 1').body,
  }).toEqual({
    page: true,
    pageFragment: true,
    template: true,
    otherType: undefined,
    unauthored: undefined,
    text: undefined,
    pageNode: true,
    otherTypeNode: { '@expr/range_query': { from: 'spans', select: 'a' } },
    unauthoredNode: false,
    textNode: { '@expr/query': 'SELECT 1' },
  });
});
