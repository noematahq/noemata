import { describe, expect, it } from 'vitest';
import { remarkRewriteMdLinks } from './remark_rewrite_md_links.ts';

interface Node {
  type: string;
  url?: string;
  children?: Node[];
}

const CONTENT = '/repo/packages/docs/content';

/**
 * Run the plugin over a single link from a given source page and return the
 * rewritten url. `from` is the page's path relative to the content root.
 */
function rewrite(url: string, from = 'docs/pages/templates.md'): string | undefined {
  const link: Node = { type: 'link', url };
  remarkRewriteMdLinks()(
    { type: 'root', children: [{ type: 'paragraph', children: [link] }] },
    { path: `${CONTENT}/${from}` },
  );
  return link.url;
}

describe('remarkRewriteMdLinks', () => {
  it('resolves a parent path to a root-absolute route', () => {
    // The bug: from /docs/pages/templates/, a relative `../frames/views/`
    // resolved to /docs/pages/frames/views/. Root-absolute fixes it.
    expect(rewrite('../frames/views.md')).toBe('/docs/frames/views/');
  });

  it('resolves a sibling page to a root-absolute route', () => {
    expect(rewrite('measures.md', 'docs/frames/views.md')).toBe('/docs/frames/measures/');
  });

  it('resolves correctly from an index page too', () => {
    expect(rewrite('../frames/views.md', 'docs/pages/index.md')).toBe('/docs/frames/views/');
  });

  it('collapses a directory index to the directory route', () => {
    expect(rewrite('getting-started/index.md', 'docs/index.md')).toBe('/docs/getting-started/');
  });

  it('preserves a #hash', () => {
    expect(rewrite('views.md#scalars', 'docs/frames/measures.md')).toBe(
      '/docs/frames/views/#scalars',
    );
  });

  it('leaves external links untouched', () => {
    expect(rewrite('https://example.com/readme.md')).toBe('https://example.com/readme.md');
  });

  it('leaves in-page anchors and non-md links untouched', () => {
    expect(rewrite('#section')).toBe('#section');
    expect(rewrite('../reference/')).toBe('../reference/');
  });

  it('falls back to a relative rewrite when the source path is unknown', () => {
    const link: Node = { type: 'link', url: 'install.md' };
    remarkRewriteMdLinks()({ type: 'root', children: [{ type: 'paragraph', children: [link] }] });
    expect(link.url).toBe('install/');
  });

  it('rewrites links nested deep in the tree', () => {
    const link: Node = { type: 'link', url: 'views.md' };
    const tree: Node = {
      type: 'root',
      children: [{ type: 'list', children: [{ type: 'listItem', children: [link] }] }],
    };
    remarkRewriteMdLinks()(tree, { path: `${CONTENT}/docs/frames/index.md` });
    expect(link.url).toBe('/docs/frames/views/');
  });
});
