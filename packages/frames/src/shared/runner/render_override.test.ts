import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../document/page_document_kind.ts';
import { applyOverlay, pageOverlay } from '../override/apply_overlay.ts';
import { createMemoryFrameStore } from '../testing/frame_fixture.ts';
import { MergedDocument } from '../document/merged_document.ts';
import { toRenderOverride, type PageOverride } from './render_override.ts';

describe('toRenderOverride', () => {
  const OVERRIDE: PageOverride = { page: { '@block/text': { text: 'new' } } };

  /** Which mechanism carries the page, where it lands, and what validation gates on. */
  const carried = (documentPath: string) => {
    const override = toRenderOverride(documentPath, OVERRIDE, 'demo');
    const file = 'overlay' in override ? override.overlay : override.virtual;
    return {
      via: 'overlay' in override ? 'overlay' : 'virtual',
      path: file.path,
      renderedPath: file.renderedPath,
    };
  };

  it('places the page by whether the target already has one', () => {
    expect([
      // A page document takes an overlay on itself; a frame is given a page
      // beside it, since a frame carries a view and no page to replace.
      carried('@frames/demo.page.json'),
      carried('@frames/demo.frame.json'),
      carried('@frames/demo/index.frame.json'),
    ]).toEqual([
      {
        via: 'overlay',
        path: '@frames/demo.page.overrides.json',
        renderedPath: '@frames/demo.page.json',
      },
      { via: 'virtual', path: '@frames/demo.page.json', renderedPath: '@frames/demo.page.json' },
      {
        via: 'virtual',
        path: '@frames/demo/index.page.json',
        renderedPath: '@frames/demo/index.page.json',
      },
    ]);
  });

  it('carries the page text, and templates when the override brought them', () => {
    const withTemplates: PageOverride = { page: {}, templates: { t: {} } };
    const texts = ['@frames/demo.page.json', '@frames/demo.frame.json'].map((path) => {
      const override = toRenderOverride(path, withTemplates, 'demo');
      return JSON.parse(('overlay' in override ? override.overlay : override.virtual).text);
    });
    // The overlay leaves the page document's authored title in place; the
    // virtual page is a whole document, so it is titled after its route.
    expect(texts).toEqual([
      { page: {}, templates: { t: {} } },
      { title: 'demo', page: {}, templates: { t: {} } },
    ]);
  });

  it('gives a frame with no page the sections the override declares', async () => {
    const carried = toRenderOverride(
      '@frames/bare.frame.json',
      {
        page: { '@block/outlet': {} },
        routes: { children: { cpu: { title: 'CPU', '@block/fragment': [] } } },
      },
      'bare',
    );
    if (!('virtual' in carried)) {
      throw new Error('a frame document takes a virtual page');
    }
    const store = await createMemoryFrameStore({
      '@frames/bare.frame.json': { view: { tables: {} } },
      [carried.virtual.path]: carried.virtual.text,
    });
    const { host, section } = await store.resolveRouteDescent('bare/cpu');
    expect({ page: host.pagePath, section: section?.key }).toEqual({
      page: '@frames/bare.page.json',
      section: 'cpu',
    });
  });

  it('rejects a path that is neither a frame nor a page', () => {
    expect(() => carried('@frames/notes.md')).toThrow(/not a frame or page document/);
  });
});

describe('the overlay applied to a page document', () => {
  const base = MergedDocument.fromText(
    pageDocumentKind,
    JSON.stringify({
      title: 'Demo',
      templates: { kept: {} },
      page: { '@block/text': { text: 'authored' } },
    }),
    { path: '@frames/demo.page.json', cached: testInterning.cached },
  );

  const merge = (override: PageOverride) => {
    const carried = toRenderOverride('@frames/demo.page.json', override, 'demo');
    if (!('overlay' in carried)) {
      throw new Error('a page document takes an overlay');
    }
    return applyOverlay(pageOverlay, base, carried.overlay.text, carried.overlay.path).definition;
  };

  it('replaces the page and leaves everything else authored', () => {
    // The whole contract of `--page`: only the page differs, so the title and
    // the templates a `#/block/…` ref reaches stay exactly as authored.
    const merged = merge({
      page: { '@block/table': { id: 'query', from: { query: 'SELECT 1' } } },
    });
    expect(merged.page).toEqual({ '@block/table': { id: 'query', from: { query: 'SELECT 1' } } });
    expect({ title: merged.title, templates: merged.templates }).toEqual({
      title: 'Demo',
      templates: { kept: {} },
    });
  });

  it('adds the sections the override declares to the authored ones', () => {
    const section = (text: string) => ({ title: text, '@block/text': { text } });
    const authored = MergedDocument.fromText(
      pageDocumentKind,
      JSON.stringify({
        title: 'Hub',
        routes: { default: 'overview', children: { overview: section('overview') } },
        page: { '@block/outlet': {} },
      }),
      { path: '@frames/hub.page.json', cached: testInterning.cached },
    );
    const carried = toRenderOverride(
      '@frames/hub.page.json',
      { page: { '@block/outlet': {} }, routes: { children: { cpu: section('cpu') } } },
      'hub',
    );
    if (!('overlay' in carried)) {
      throw new Error('a page document takes an overlay');
    }
    const merged = applyOverlay(pageOverlay, authored, carried.overlay.text, carried.overlay.path);
    expect(merged.definition.routes).toEqual({
      default: 'overview',
      children: { overview: section('overview'), cpu: section('cpu') },
    });
  });

  it('reports a malformed page against the override, not the page', () => {
    // The override schema validates it, so the error names the thing the user
    // just typed rather than the file they did not touch.
    expect(() => merge({ page: { '@block/nope': {} } })).toThrow(/demo.page.overrides.json/);
  });
});
