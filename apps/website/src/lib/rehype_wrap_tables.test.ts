import { describe, expect, it } from 'vitest';
import { rehypeWrapTables } from './rehype_wrap_tables.ts';

interface HastNode {
  type: string;
  tagName?: string;
  properties?: Record<string, unknown>;
  children?: HastNode[];
}

describe('rehypeWrapTables', () => {
  it('wraps a top-level table in a table-wrap div', () => {
    const tree: HastNode = {
      type: 'root',
      children: [
        { type: 'element', tagName: 'p', children: [] },
        { type: 'element', tagName: 'table', children: [] },
      ],
    };

    rehypeWrapTables()(tree);

    expect(tree).toEqual({
      type: 'root',
      children: [
        { type: 'element', tagName: 'p', children: [] },
        {
          type: 'element',
          tagName: 'div',
          properties: { className: ['table-wrap'] },
          children: [{ type: 'element', tagName: 'table', children: [] }],
        },
      ],
    });
  });

  it('wraps nested tables without double-wrapping existing wrappers', () => {
    const tree: HastNode = {
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'blockquote',
          children: [{ type: 'element', tagName: 'table', children: [] }],
        },
        {
          type: 'element',
          tagName: 'div',
          properties: { className: ['table-wrap'] },
          children: [{ type: 'element', tagName: 'table', children: [] }],
        },
      ],
    };

    rehypeWrapTables()(tree);

    expect(tree).toEqual({
      type: 'root',
      children: [
        {
          type: 'element',
          tagName: 'blockquote',
          children: [
            {
              type: 'element',
              tagName: 'div',
              properties: { className: ['table-wrap'] },
              children: [{ type: 'element', tagName: 'table', children: [] }],
            },
          ],
        },
        {
          type: 'element',
          tagName: 'div',
          properties: { className: ['table-wrap'] },
          children: [{ type: 'element', tagName: 'table', children: [] }],
        },
      ],
    });
  });
});
