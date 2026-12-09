import { describe, expect, test } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { invocationRoot } from '@noemata/sql/testing/invocation_root.ts';
import type { QueryInvocationNode } from '@noemata/sql/query_invocation_node.ts';
import type { QueryNode } from '@noemata/sql/query_node.ts';
import { testDialect } from '@noemata/test-dialect/dialect.ts';
import { definitionQueryNode } from '../blocks/nodes/expressions/query/authored_structured_query_node.ts';
import { NotebookCellDocument } from './source_document.ts';
import { PageDefinitionNode } from './page_definition_node.ts';
import { pageDocumentKind } from './page_document_kind.ts';
import { MergedDocument } from './merged_document.ts';
import { collectUsedTypes } from './used_fragment_types.ts';

describe('a page document', () => {
  test('exposes the parsed definition and registers fragments', () => {
    const text = `{
  "title": "Logs",
  "page": { "@block/text": { "value": "hi" } }
}`;
    const doc = MergedDocument.fromText(pageDocumentKind, text, {
      path: '@frames/services/logs.page.json',
      cached: testInterning.cached,
    });
    expect(doc.definition.title).toBe('Logs');
    const page = doc.definition.page as { '@block/text': object };
    expect(doc.getPointer(page)).toBe('/page');
    expect([...collectUsedTypes(doc.definition).blocks]).toEqual(['@block/text']);
  });

  test('normalizes relative use-refs against the page file location', () => {
    const text = JSON.stringify({ page: { '@block/use': './buttons.templates.json#primary' } });
    const doc = MergedDocument.fromText(pageDocumentKind, text, {
      path: '@frames/services/logs.page.json',
      cached: testInterning.cached,
    });
    expect([...doc.refs.templateFiles]).toEqual(['@frames/services/buttons.templates.json']);
  });

  test('resolves a relative @block/md file against the page file location', () => {
    const text = JSON.stringify({
      page: {
        '@block/column': {
          items: [
            { '@block/md': { file: './guide.md' } },
            { '@block/md': { file: '../shared/intro.md', size: 'sm' } },
            { '@block/md': { file: '@frames/docs/notes.md' } },
          ],
        },
      },
    });
    const doc = MergedDocument.fromText(pageDocumentKind, text, {
      path: '@frames/services/logs.page.json',
      cached: testInterning.cached,
    });
    const page = doc.definition.page as { '@block/column': { items: unknown[] } };
    expect(page['@block/column'].items).toEqual([
      { '@block/md': { file: '@frames/services/guide.md' } },
      { '@block/md': { file: '@frames/shared/intro.md', size: 'sm' } },
      { '@block/md': { file: '@frames/docs/notes.md' } },
    ]);
  });

  test('resolves the references in the cells of literal Markdown text, including nested Markdown', () => {
    const nested = ['```block', '{ "@block/md": { "file": "./other.md" } }', '```'].join('\n');
    const text = [
      'Intro.',
      '```block',
      '{ "@block/use": "./cards.templates.json#/block/label" }',
      '```',
      '```block',
      JSON.stringify({ '@block/md': nested }),
      '```',
      '```block',
      '{ "@block/use": "#/block/local" }',
      '```',
      '```block',
      '{ "@block/use_lazy": "./lazy.templates.json#/block/later" }',
      '```',
    ].join('\n');
    const doc = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({ page: { '@block/md': { text } } }),
      {
        path: '@frames/docs/index.page.json',
        cached: testInterning.cached,
      },
    );

    const resolved = (doc.definition.page as { '@block/md': { text: string } })['@block/md'].text;
    expect(resolved).toContain('"@block/use": "@frames/docs/cards.templates.json#/block/label"');
    expect(resolved).toContain('\\"file\\": \\"@frames/docs/other.md\\"');
    // A local ref names a template of the page.
    expect(resolved).toContain('"@block/use": "@frames/docs/index.page.json#/block/local"');
    expect(resolved).toContain(
      '"@block/use_lazy": "@frames/docs/lazy.templates.json#/block/later"',
    );
    expect({
      templateFiles: [...doc.refs.templateFiles],
      lazyTemplateFiles: [...doc.refs.lazyTemplateFiles],
    }).toEqual({
      templateFiles: ['@frames/docs/cards.templates.json'],
      lazyTemplateFiles: ['@frames/docs/lazy.templates.json'],
    });
  });

  test("normalizes a section's inline use-ref the same way", () => {
    // The reason a section is a `WithBlock` rather than a bare ref string: the
    // `@block/use` key sits on the section object itself, so the same
    // materialization pass resolves the relative path and registers the file in
    // the template closure. A ref held in a plain string field would get
    // neither, and the section would render nothing.
    const text = JSON.stringify({
      title: 'Hub',
      routes: {
        children: { cpu: { title: 'CPU', '@block/use': './cpu.templates.json#/block/body' } },
      },
      page: { '@block/outlet': {} },
    });
    const doc = MergedDocument.fromText(pageDocumentKind, text, {
      path: '@frames/hub/index.page.json',
      cached: testInterning.cached,
    });
    expect([...doc.refs.templateFiles]).toEqual(['@frames/hub/cpu.templates.json']);
  });

  test('builds the query definition node of each query fragment when it parses', () => {
    const query = { from: 'spans', select: 'ServiceName' };
    const doc = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        page: {
          '@block/col': {
            children: [
              { '@block/text': { value: { '@expr/query': query } } },
              { '@block/text': { value: { '@expr/timeseries_query': query } } },
              { '@block/text': { format: 'number', '@expr/unbound_query': query } },
              { '@block/text': { value: { '@expr/query': 'SELECT 1' } } },
              {
                '@block/text': {
                  value: { '@expr/paired_query': { ...query, resolution: 'none' } },
                },
              },
              { '@block/text': { value: { '@expr/grouping_set': { from: 'sets', set: 'a' } } } },
              { '@block/text': { value: { '@expr/grouping_set': [{ '@expr/context': 'sets' }] } } },
              { '@block/text': { value: { '@expr/from_workflows': { limit: 1 } } } },
              { '@block/text': { value: { '@expr/literal': { '@expr/query': query } } } },
              { '@block/text': { value: { '@expr/query': [{ '@expr/context': 'rows' }, query] } } },
              { '@block/text': { value: { '@expr/from_resources': {} } } },
            ],
          },
        },
      }),
      { path: '@frames/services/logs.page.json', cached: testInterning.cached },
    );
    const queries = [...doc.definitionNode.body].flatMap(([type, byInput]) =>
      [...byInput.values()].map((node) => `${type}: ${node.constructor.name}`),
    );
    const input = (child: number, type: string) =>
      (
        doc.getFragment(`/page/@block~1col/children/${child}/@block~1text/value`) as Record<
          string,
          object
        >
      )[type]!;
    const first = input(0, '@expr/query');
    const withoutProps = doc.definitionNode.query(
      '@expr/grouping_set',
      input(6, '@expr/grouping_set'),
    )!;
    expect({
      node: doc.definitionNode instanceof PageDefinitionNode,
      queries,
      held:
        doc.definitionNode.query('@expr/query', first) ===
        doc.definitionNode.query('@expr/query', first),
      otherType: doc.definitionNode.query('@expr/range_query', first),
      unauthored: doc.definitionNode.query('@expr/query', { from: 'spans' }),
    }).toEqual({
      node: true,
      // The SQL text of a query has a node. No evaluation reads a node for a
      // query's tuple input or for a listed table without clauses.
      queries: [
        '@expr/query: QueryDefinitionNode',
        '@expr/query: QueryDefinitionNode',
        '@expr/query: QueryDefinitionNode',
        '@expr/timeseries_query: QueryDefinitionNode',
        '@expr/unbound_query: QueryDefinitionNode',
        '@expr/paired_query: PairedQueryDefinitionNode',
        '@expr/grouping_set: QueryDefinitionNode',
        '@expr/grouping_set: QueryDefinitionNode',
        '@expr/from_workflows: QueryDefinitionNode',
      ],
      held: true,
      otherType: undefined,
      unauthored: undefined,
    });
    // Parse stores the input. The first evaluation composes the query and reports the missing props.
    expect(() => definitionQueryNode(withoutProps)).toThrow(TypeError);
  });

  test('a parsed definition keeps the lowering that every query over it binds', () => {
    const text = JSON.stringify({
      page: {
        '@block/text': {
          value: {
            '@expr/query': {
              from: { query: 'SELECT ServiceName FROM spans' },
              select: 'ServiceName',
            },
          },
        },
      },
    });
    const load = () =>
      MergedDocument.fromText(pageDocumentKind, text, {
        path: '@frames/services/logs.page.json',
        cached: testInterning.cached,
      });
    const ambient = { timezone: 'UTC', roundTimerange: false } as const;
    const lowered = (doc: MergedDocument<'page_definition'>) => {
      const fragment = doc.getFragment('/page/@block~1text/value') as { '@expr/query': object };
      const query = definitionQueryNode(
        doc.definitionNode.query('@expr/query', fragment['@expr/query'])!,
      );
      return query.lower(query.walk.reconstruct([]), ambient, testDialect);
    };
    const doc = load();
    const reloaded = load();
    const nested = (bound: QueryNode) => {
      const node = invocationRoot(bound);
      return node.kind === 'select' && node.body.from?.kind === 'select'
        ? node.body.from.body
        : undefined;
    };
    expect({
      body:
        (lowered(doc).node as QueryInvocationNode).prepared ===
        (lowered(doc).node as QueryInvocationNode).prepared,
      reloaded: nested(lowered(reloaded).node)!.items === nested(lowered(doc).node)!.items,
    }).toEqual({ body: true, reloaded: true });
  });
});

describe('NotebookCellDocument', () => {
  test('builds no query definition nodes', () => {
    const doc = NotebookCellDocument.fromText(
      JSON.stringify({ '@block/text': { value: { '@expr/query': { from: 'spans' } } } }),
      { path: '@frames/services/notes.md' },
    );
    expect(doc.definitionNode.body.size).toBe(0);
  });
});
