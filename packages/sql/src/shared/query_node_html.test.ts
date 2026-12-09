import { describe, expect, it } from 'vitest';
import { q, type QueryNode } from './query_node.ts';
import { queryNodeHTML } from './query_node_html.ts';

/** The ids of the printed nodes carrying `mark`, and the links to earlier nodes. */
function summary(html: string, mark: string) {
  return {
    nodes: Number(/<p class="counts">(\d+) nodes/.exec(html)?.[1]),
    marked: [...html.matchAll(new RegExp(`class="node mark-${mark}" id="s0-n(\\d+)"`, 'g'))].map(
      (match) => Number(match[1]),
    ),
    links: [...html.matchAll(/href="#s0-n(\d+)">↺ (\w+) #/g)].map(
      (match) => `${match[2]} #${match[1]}`,
    ),
  };
}

describe('queryNodeHTML', () => {
  it('prints each node once, links repeated nodes, and marks the nodes a section names', () => {
    const shared = q.uncached.ident('html_test_shared');
    const marked = q.uncached.binary(shared, { greater_than: {} }, q.uncached.number(1));
    const root = q.uncached.select({
      items: [q.uncached.selectItem(shared)],
      from: q.uncached.ident('html_test_table'),
      where: marked,
    });
    const html = queryNodeHTML({
      title: 'Test <page>',
      marks: [{ name: 'new', label: 'new', color: '#e0a000' }],
      groups: [
        {
          title: 'group',
          sections: [
            {
              title: 'select',
              node: root,
              marks: (node: QueryNode) => (node === marked ? ['new'] : []),
            },
          ],
        },
      ],
    });
    expect({
      ...summary(html, 'new'),
      escapedTitle: html.includes('<title>Test &lt;page&gt;</title>'),
    }).toEqual({
      // select, select item, the shared identifier, the table, the comparison, and its literal.
      nodes: 6,
      marked: [4],
      links: ['identifier #2'],
      escapedTitle: true,
    });
  });

  it('prints an invocation as its prepared body and its arguments by slot', () => {
    const template = q.template({ value: 'expression' }, ({ value }, tq) =>
      tq.call('html_test_call', [value]),
    );
    const html = queryNodeHTML({
      title: 'Invocation',
      marks: [],
      groups: [
        {
          title: 'group',
          sections: [{ title: 'call', node: template.bind({ value: q.uncached.number(7) }) }],
        },
      ],
    });
    expect({
      prepared: html.includes('<span class="field">prepared body</span>'),
      slot: html.includes('<span class="field">slot 0 &quot;expression&quot;</span>'),
    }).toEqual({ prepared: true, slot: true });
  });
});
