import { afterEach, expect, it, vi } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { visitTemplateUses } from '../templates/walk_use_refs.ts';
import { pageDocumentKind } from './page_document_kind.ts';
import { analyzeFragments, indexDocumentValue } from './fragment_analysis.ts';
import { collectUsedTypes } from './used_fragment_types.ts';
import { MergedDocument } from './merged_document.ts';

afterEach(() => {
  vi.restoreAllMocks();
});
function document() {
  return MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      page: { '@block/use': './helpers.templates.json#card' },
      templates: {
        expressions: {
          token: { reference: { '@expr/secret': './token.secret.json' } },
          literal: {
            reference: {
              '@expr/literal': {
                '@expr/use': './ignored.templates.json#data',
                '@expr/secret': './data.secret.json',
              },
            },
          },
        },
      },
    }),
    { path: '@frames/test.page.json', cached: testInterning.cached },
  );
}

it('reuses materialization analysis for node types and references without reading objects again', () => {
  const doc = document();
  const entries = vi.spyOn(Object, 'entries');
  const refs: string[] = [];
  visitTemplateUses(doc.definition, (ref) => refs.push(ref));
  const types = collectUsedTypes(doc.definition.templates);
  expect(entries).not.toHaveBeenCalled();
  expect(refs).toEqual(['@frames/helpers.templates.json#card']);
  expect([...types.expressions]).toEqual(['@expr/secret', '@expr/literal', '@expr/use']);
});

it('records subtree pointers and literal boundaries without discarding nested fragments', () => {
  const doc = document();
  expect(
    [...analyzeFragments(doc.definition.templates).occurrences()]
      .filter(({ dataDepth }) => dataDepth === 0)
      .map(({ key, input, pointer }) => ({
        key,
        input,
        pointer,
      })),
  ).toEqual([
    {
      key: '@expr/secret',
      input: '@frames/token.secret.json',
      pointer: '/expressions/token/reference',
    },
    {
      key: '@expr/literal',
      input: {
        '@expr/use': './ignored.templates.json#data',
        '@expr/secret': './data.secret.json',
      },
      pointer: '/expressions/literal/reference',
    },
  ]);
  expect([...doc.refs.templateFiles]).toEqual(['@frames/helpers.templates.json']);
  expect(
    [...analyzeFragments(doc.definition.templates).occurrences()]
      .filter(({ dataDepth }) => dataDepth > 0)
      .map(({ key, dataDepth }) => ({ key, dataDepth })),
  ).toEqual([
    { key: '@expr/use', dataDepth: 1 },
    { key: '@expr/secret', dataDepth: 1 },
  ]);
});

it('indexes only new merged containers and preserves pointers for reused subtrees', () => {
  const doc = document();
  const merged = { first: doc.getFragment('/page'), 'second/~': doc.getFragment('/page') };
  const entries = vi.spyOn(Object, 'entries');
  const index = indexDocumentValue(merged);
  expect(entries.mock.calls.map(([value]) => value)).toEqual([merged]);
  expect([...index.occurrences()].map(({ pointer }) => pointer)).toEqual(['/first', '/second~1~0']);
  expect(analyzeFragments(merged)).toBe(index);
});

it('does not cache mutable generated values between analyses', () => {
  const value = { '@expr/use': '#first' };
  expect([...analyzeFragments(value).occurrences()].map(({ input }) => input)).toEqual(['#first']);
  value['@expr/use'] = '#second';
  expect([...analyzeFragments(value).occurrences()].map(({ input }) => input)).toEqual(['#second']);
});

it('retains block types returned by literals for consumers that render the result', () => {
  const doc = MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      page: {
        '@block/fragment': { '@expr/literal': { '@block/text': 'Hello' } },
      },
    }),
    { path: '@frames/literal.page.json', cached: testInterning.cached },
  );
  expect([...collectUsedTypes(doc.definition).blocks]).toEqual(['@block/fragment', '@block/text']);
  const payload = doc.getFragment('/page/@block~1fragment/@expr~1literal');
  expect(
    [...analyzeFragments(payload).occurrences()].map(({ key, dataDepth }) => ({
      key,
      dataDepth,
    })),
  ).toEqual([{ key: '@block/text', dataDepth: 0 }]);
});
