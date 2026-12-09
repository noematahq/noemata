import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import type { FileEntry } from '@noemata/cwd/file_system';
import { frameDocumentKind } from '../document/frame_document_kind.ts';
import { MergedDocument } from '../document/merged_document.ts';
import type { FrameTree } from './frame_tree.ts';
import { buildRouteTrie } from './route_trie.ts';
import { validateFrameLinks } from './validate_links.ts';

function trieOf(ids: string[]) {
  const entries = new Map<string, FileEntry>();
  for (const id of ids) {
    const path = `@frames/${id}/index.frame.json`;
    entries.set(path, { path, hash: 'h' });
  }
  const tree: FrameTree = { entries, overlays: new Map(), packs: new Map() };
  return buildRouteTrie(tree);
}

function docOf(page: unknown): MergedDocument<'frame_definition'> {
  return MergedDocument.fromText(frameDocumentKind, JSON.stringify({ page }), {
    path: '@frames/host/index.frame.json',
    cached: testInterning.cached,
  });
}

const trie = trieOf(['services', 'services/{ServiceName}']);
/** What `validateAll` reads out of every page's `children`. */
const NO_SECTIONS: ReadonlySet<string> = new Set();

describe('validateFrameLinks', () => {
  it('accepts a placeholder target whose placeholders are all supplied', () => {
    const doc = docOf({
      '@block/link': {
        route: {
          route: 'services/{ServiceName}',
          params: { ServiceName: { '@expr/state': 'x' } },
          '@block/text': 'ok',
        },
      },
    });
    expect(validateFrameLinks(doc, trie, NO_SECTIONS)).toEqual([]);
  });

  it('ignores plain string (URL) targets', () => {
    const doc = docOf({
      '@block/link': { to: { url: 'https://example.com', text: 'external' } },
    });
    expect(validateFrameLinks(doc, trie, NO_SECTIONS)).toEqual([]);
  });

  it('flags a missing placeholder param and an unresolvable target, with pointers', () => {
    const doc = docOf({
      '@block/column': {
        children: [
          {
            '@block/link': { route: { route: 'services/{ServiceName}', text: 'missing' } },
          },
          {
            '@block/link': {
              route: { route: 'nope/{X}', params: { X: '1' }, text: 'bad' },
            },
          },
        ],
      },
    });

    const issues = validateFrameLinks(doc, trie, NO_SECTIONS);
    expect(
      issues
        .map((issue) => ({ kind: issue.kind, hasPointer: issue.pointer.length > 0 }))
        .sort((a, b) => a.kind.localeCompare(b.kind)),
    ).toEqual([
      { kind: 'link_param_missing', hasPointer: true },
      { kind: 'link_target_not_found', hasPointer: true },
    ]);
  });

  it('checks panel title links and the links of row, cell, and event triggers', () => {
    const doc = docOf({
      '@block/column': {
        children: [
          { '@block/table': { from: 't', link: { route: 'nope' } } },
          { '@block/table': { from: 't', row_trigger: { link: { route: 'nope' } } } },
          {
            '@block/workflows': {
              row_trigger: { peek: { click: { '@block/drawer': {} }, link: { route: 'nope' } } },
            },
          },
          { '@block/waffle': { from: 't', cell_trigger: { link: { route: 'nope' } } } },
          {
            '@block/timeline': {
              rail: {
                event_trigger: { link: { route: 'nope' } },
                labels: { trigger: { link: { route: 'services/{ServiceName}' } } },
              },
            },
          },
        ],
      },
    });
    const items = '/page/@block~1column/children';
    expect(
      validateFrameLinks(doc, trie, NO_SECTIONS).map((issue) => `${issue.kind} ${issue.pointer}`),
    ).toEqual([
      `link_target_not_found ${items}/0/@block~1table/link/route`,
      `link_target_not_found ${items}/1/@block~1table/row_trigger/link/route`,
      `link_target_not_found ${items}/2/@block~1workflows/row_trigger/peek/link/route`,
      `link_target_not_found ${items}/3/@block~1waffle/cell_trigger/link/route`,
      `link_target_not_found ${items}/4/@block~1timeline/rail/event_trigger/link/route`,
      `link_param_missing ${items}/4/@block~1timeline/rail/labels/trigger/link/route`,
    ]);
  });

  it('accepts a target naming a section its page declares', () => {
    // A trie with no dynamic child under `hub`, so `hub/overview` can only be a
    // section — under `services` it would match `{ServiceName}` instead.
    const hubTrie = trieOf(['hub']);
    const doc = docOf({
      '@block/link': { route: { route: 'hub/overview', text: 'Overview' } },
    });
    expect(validateFrameLinks(doc, hubTrie, new Set(['hub/overview']))).toEqual([]);
    expect(validateFrameLinks(doc, hubTrie, NO_SECTIONS).map((issue) => issue.kind)).toEqual([
      'link_target_not_found',
    ]);
  });

  it('validates embedded frames and allows unbound route params', () => {
    const doc = docOf({
      '@block/column': {
        items: [
          { '@block/frame': { route: 'services/{ServiceName}', '@block/text': 'borrowed view' } },
          { '@block/context': { frame: 'services', '@block/text': 'borrowed' } },
          { '@block/frame': { route: 'nope', '@block/text': 'missing' } },
          { '@block/context': { frame: { route: 'gone/{X}' }, '@block/text': 'missing' } },
          { '@block/frame': { frame_id: 'anything/at/all', '@block/text': 'concrete' } },
        ],
      },
    });
    expect(validateFrameLinks(doc, trie, NO_SECTIONS)).toEqual([
      {
        kind: 'link_target_not_found',
        message: 'Frame reference "nope" does not resolve to a frame',
        pointer: '/page/@block~1column/items/2/@block~1frame',
      },
      {
        kind: 'link_target_not_found',
        message: 'Frame reference "gone/{X}" does not resolve to a frame',
        pointer: '/page/@block~1column/items/3/@block~1context/frame',
      },
    ]);
  });

  it('validates tab links and bare routes', () => {
    const doc = docOf({
      '@block/tabs': {
        links: {
          items: [{ route: 'services' }, { route: 'nope' }, { frame_id: 'services/checkout' }],
          '@block/outlet': {},
        },
      },
    });
    expect(
      validateFrameLinks(doc, trie, NO_SECTIONS).map(({ kind, pointer }) => ({ kind, pointer })),
    ).toEqual([
      { kind: 'link_target_not_found', pointer: '/page/@block~1tabs/links/items/1/route' },
    ]);
  });

  it('ignores the concrete and URL arms — neither names a pattern to resolve', () => {
    const doc = docOf({
      '@block/column': {
        items: [
          { '@block/link': { frame_id: { frame_id: 'anything/at/all', text: 'a' } } },
          { '@block/link': { to: { url: 'https://example.com', text: 'b' } } },
        ],
      },
    });
    expect(validateFrameLinks(doc, trie, NO_SECTIONS)).toEqual([]);
  });
});
