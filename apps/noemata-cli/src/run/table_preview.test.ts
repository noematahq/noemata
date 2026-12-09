import { describe, expect, it } from 'vitest';
import type { Snapshot } from '@noemata/frames/shared/blocks/runtime/snapshot.ts';
import { extractTablePreview } from './table_preview.ts';

const text = (value: string) => ({ id: 't', type: '@element/text', props: { text: value } });

function snapshot(root: unknown): Snapshot {
  return { settled: true, root } as Snapshot;
}

function tableNode(children: Record<string, unknown>): unknown {
  return {
    id: 'query',
    type: '@element/table',
    props: {
      density: 'comfortable',
      children: {
        header: [],
        rows: [],
        detail: null,
        rowLinks: null,
        pagination: null,
        ...children,
      },
    },
  };
}

describe('extractTablePreview', () => {
  it('reads the header and rows as the strings the table displayed', () => {
    const preview = extractTablePreview(
      snapshot(
        tableNode({
          header: [text('Service'), text('n')],
          rows: [
            [text('frontend'), text('41,203')],
            [text('checkout'), text('28,910')],
          ],
        }),
      ),
    );

    expect(preview).toEqual({
      columns: ['Service', 'n'],
      rows: [
        ['frontend', '41,203'],
        ['checkout', '28,910'],
      ],
      pagination: null,
    });
  });

  it('reads a cell whose value is nested inside another block', () => {
    // A cell is a block — a link wrapping a text, a badge — so the displayed
    // value is whatever text it renders, wherever that sits.
    const linkCell = {
      id: 'l',
      type: '@element/link',
      props: { children: { block: text('frontend') } },
    };
    const preview = extractTablePreview(
      snapshot(tableNode({ header: [text('Service')], rows: [[linkCell]] })),
    );
    expect(preview?.rows).toEqual([['frontend']]);
  });

  it('reports which rows the page holds, so the first page cannot read as the whole result', () => {
    const paginated = (props: Record<string, unknown>) =>
      extractTablePreview(
        snapshot(
          tableNode({
            header: [text('n')],
            rows: [[text('1')]],
            pagination: {
              id: 'p',
              type: '@element/pagination',
              props: { page: 0, pageSize: 10, rowCount: 10, hasNext: true, total: null, ...props },
            },
          }),
        ),
      )?.pagination;
    expect({
      withoutTotal: paginated({}),
      withTotal: paginated({ total: 70 }),
      lastPage: paginated({ page: 6, hasNext: false }),
      onePage: paginated({ rowCount: 4, hasNext: false }),
    }).toEqual({
      withoutTotal: 'rows 1–10, more on the next page',
      withTotal: 'rows 1–10 of 70',
      lastPage: 'rows 61–70',
      onePage: null,
    });
  });

  it('finds the table wherever it sits in the tree', () => {
    const preview = extractTablePreview(
      snapshot({
        id: 'p',
        type: '@element/page',
        props: { children: [tableNode({ header: [text('n')], rows: [[text('1')]] })] },
      }),
    );
    expect(preview?.columns).toEqual(['n']);
  });

  it('is null when the render produced no table', () => {
    expect(extractTablePreview(snapshot(text('just some text')))).toBeNull();
    expect(extractTablePreview(snapshot(null))).toBeNull();
  });

  it('keeps an empty result distinguishable from no table at all', () => {
    expect(extractTablePreview(snapshot(tableNode({ header: [text('n')] })))).toEqual({
      columns: ['n'],
      rows: [],
      pagination: null,
    });
  });
});
