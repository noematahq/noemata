import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from './page_document_kind.ts';
import { pageOf } from './route_document.ts';
import { MergedDocument } from './merged_document.ts';

const document = MergedDocument.fromText(
  pageDocumentKind,
  JSON.stringify({
    title: 'Hub',
    routes: { children: { cpu: { title: 'CPU', '@block/text': 'cpu' } } },
    page: { '@block/text': 'hub' },
  }),
  { path: '@frames/hub/index.page.json', cached: testInterning.cached },
);

describe('pageOf', () => {
  it('yields the page a document renders', () => {
    expect(pageOf(document)).toEqual({ '@block/text': 'hub' });
  });

  it('yields a named section instead', () => {
    expect(pageOf(document, 'cpu')).toEqual({ '@block/text': 'cpu' });
  });

  it('yields nothing for a section the page does not declare', () => {
    expect(pageOf(document, 'gone')).toBeUndefined();
  });

  it('yields nothing for a page whose routes declare no children', () => {
    // A page document parses without validating, so a hand-authored `routes`
    // block missing `children` reaches here.
    const malformed = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({ title: 'Hub', routes: { default: 'cpu' }, page: {} }),
      { path: '@frames/hub/index.page.json', cached: testInterning.cached },
    );
    expect(pageOf(malformed, 'cpu')).toBeUndefined();
  });
});
