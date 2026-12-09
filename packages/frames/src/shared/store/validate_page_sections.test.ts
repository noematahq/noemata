import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { FileEntry } from '@noemata/cwd/file_system';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import type { FrameTree } from './frame_tree.ts';
import { buildRouteTrie } from './route_trie.ts';
import { validatePageSections } from './validate_page_sections.ts';

function trieOf(paths: string[]) {
  const entries = new Map<string, FileEntry>();
  for (const path of paths) {
    entries.set(path, { path, hash: 'h' });
  }
  const tree: FrameTree = { entries, overlays: new Map(), packs: new Map() };
  return buildRouteTrie(tree);
}

function pageOf(definition: unknown): MergedDocument<'page_definition'> {
  return MergedDocument.fromText(pageDocumentKind, JSON.stringify(definition), {
    path: '@frames/hub/index.page.json',
    cached: testInterning.cached,
  });
}

const SECTION = { title: 'Overview', '@block/fragment': [] };
const trie = trieOf(['@frames/hub/index.frame.json', '@frames/hub/index.page.json']);

describe('validatePageSections', () => {
  it('accepts a routes.default naming one of the children', () => {
    const document = pageOf({
      title: 'Hub',
      routes: { default: 'overview', children: { overview: SECTION } },
      page: {},
    });
    expect(validatePageSections(document, 'hub', trie)).toEqual([]);
  });

  it('flags a tab naming a section the page does not declare', () => {
    const document = pageOf({
      title: 'Hub',
      routes: { children: { overview: SECTION } },
      page: { '@block/tabs': { children: ['overview', 'gone'] } },
    });

    expect(validatePageSections(document, 'hub', trie)).toEqual([
      {
        kind: 'tab_section_not_found',
        message:
          'Tab "gone" of page "hub" is not one of its children, so it would have nowhere to go',
        pointer: '/page/@block~1tabs/children/1',
      },
    ]);
  });

  it('accepts a tab naming a declared section', () => {
    const document = pageOf({
      title: 'Hub',
      routes: { children: { overview: SECTION } },
      page: { '@block/tabs': { children: ['overview'] } },
    });
    expect(validatePageSections(document, 'hub', trie)).toEqual([]);
  });

  it('flags a routes.default naming no child', () => {
    const document = pageOf({
      title: 'Hub',
      routes: { default: 'gone', children: { overview: SECTION } },
      page: {},
    });
    expect(
      validatePageSections(document, 'hub', trie).map(({ kind, pointer }) => ({ kind, pointer })),
    ).toEqual([{ kind: 'default_child_not_found', pointer: '/routes/default' }]);
  });

  it('flags a section a file-defined route already serves', () => {
    const shadowed = trieOf([
      '@frames/hub/index.frame.json',
      '@frames/hub/index.page.json',
      '@frames/hub/overview.page.json',
    ]);
    const document = pageOf({
      title: 'Hub',
      routes: { children: { overview: SECTION } },
      page: {},
    });
    expect(
      validatePageSections(document, 'hub', shadowed).map(({ kind, pointer }) => ({
        kind,
        pointer,
      })),
    ).toEqual([{ kind: 'section_shadowed_by_route', pointer: '/routes/children/overview' }]);
  });

  it('reads a parameterized page through the trie’s dynamic branch', () => {
    const dynamic = trieOf([
      '@frames/services/{ServiceName}/index.frame.json',
      '@frames/services/{ServiceName}/index.page.json',
      '@frames/services/{ServiceName}/tools.page.json',
    ]);
    const document = pageOf({
      title: 'Service',
      routes: { children: { tools: SECTION, cpu: SECTION } },
      page: {},
    });
    expect(
      validatePageSections(document, 'services/{ServiceName}', dynamic).map(({ kind }) => kind),
    ).toEqual(['section_shadowed_by_route']);
  });

  it('has nothing to say about a page with no children', () => {
    expect(validatePageSections(pageOf({ title: 'Hub', page: {} }), 'hub', trie)).toEqual([]);
  });
});
