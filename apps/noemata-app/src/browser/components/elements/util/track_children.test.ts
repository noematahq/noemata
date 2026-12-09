import { describe, expect, it } from 'vitest';
import { tableColumnSpan, tableColumnsTemplate } from './track_children.ts';

const PADDING = '2 * var(--table-cell-padding-x)';
const TRIGGER = 'var(--chakra-sizes-6) + var(--chakra-spacing-2xs)';

describe('tableColumnsTemplate', () => {
  it('sizes text columns to their width plus padding before sharing remaining space', () => {
    expect(
      tableColumnsTemplate(
        [
          { tracks: 1, trigger: false, width: 24 },
          { tracks: 1, trigger: false, width: 4 },
        ],
        false,
      ),
    ).toBe(
      `minmax(calc(6ch + ${PADDING}), calc(24ch + ${PADDING})) minmax(0, 24fr) ` +
        `minmax(calc(4ch + ${PADDING}), calc(4ch + ${PADDING})) minmax(0, 4fr)`,
    );
  });

  it('includes the filter trigger in a filterable text column', () => {
    expect(tableColumnsTemplate([{ tracks: 1, trigger: true, width: 9 }], false)).toBe(
      `minmax(calc(6ch + ${PADDING} + ${TRIGGER}), calc(9ch + ${PADDING} + ${TRIGGER})) minmax(0, 9fr)`,
    );
  });

  it('sizes a block column to its content', () => {
    expect(tableColumnsTemplate([{ tracks: 1, trigger: false, width: null }], false)).toBe(
      'minmax(max-content, 1fr)',
    );
  });

  it('appends a track for the column selector', () => {
    expect(
      tableColumnsTemplate([{ tracks: 1, trigger: false, width: null }], true).endsWith(
        ' min-content',
      ),
    ).toBe(true);
  });
});

describe('tableColumnSpan', () => {
  it('spans the tracks of each column kind', () => {
    expect({
      text: tableColumnSpan({ tracks: 1, trigger: true, width: 9 }),
      block: tableColumnSpan({ tracks: 1, trigger: true, width: null }),
      progress: tableColumnSpan({ tracks: 3, trigger: false, width: null }),
      filterableProgress: tableColumnSpan({ tracks: 3, trigger: true, width: null }),
    }).toEqual({ text: 2, block: 1, progress: 3, filterableProgress: 4 });
  });
});
