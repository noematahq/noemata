// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { WaterfallEvent } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { buildWaterfallColors } from './waterfall_color.ts';
import { hasSubtitles, rowHeightFor } from './waterfall.ts';
import { WaterfallTableRow, type WaterfallTableRowProps } from './waterfall_table_row.tsx';

afterEach(() => {
  cleanup();
});

const EVENT: WaterfallEvent = {
  id: 'span-1',
  parentId: null,
  start: 0,
  end: 100,
  duration: 100,
  header: { label: 'GET /api/cart', subtitle: 'frontend' },
};

function renderRow(overrides: Partial<WaterfallTableRowProps> = {}) {
  const events = [EVENT];
  const isTwoLine = hasSubtitles(events);
  return render(
    <ChakraProvider value={system}>
      <WaterfallTableRow
        row={{ kind: 'normal', event: EVENT, depth: 0, hasChildren: false }}
        viewStart={0}
        viewEnd={100}
        chartWidth={400}
        headerWidth={260}
        rowHeight={rowHeightFor(isTwoLine)}
        isTwoLine={isTwoLine}
        colors={buildWaterfallColors({ events, channel: undefined, colorMode: 'light' })}
        isNested
        isOdd={false}
        treeGuides={[]}
        hoverX={null}
        hoveredId={null}
        onHover={() => {}}
        isCollapsed={false}
        isExpandedCollapsed={false}
        totalCount={0}
        onToggleCollapse={() => {}}
        onToggleExpandCollapsed={() => {}}
        {...overrides}
      />
    </ChakraProvider>,
  );
}

/** The row, reached from the label so a provider wrapper can't shift an index. */
function rowElement(): HTMLElement {
  const label = screen.getByText('GET /api/cart', { selector: 'div' });
  return label.parentElement!.parentElement!.parentElement!;
}

/** The tooltip portals to the body, so it is found globally rather than in the row. */
function tooltipText(): string | null {
  const tooltip = screen.queryByText('GET /api/cart', { selector: 'p' });
  return tooltip?.textContent ?? null;
}

describe('WaterfallTableRow', () => {
  // The tooltip is mounted by the row rather than by each half, so crossing
  // from the label into the bar never unmounts it (a remount would replay the
  // open animation). That the pointer stays inside one element is a browser
  // fact, so the no-flicker behaviour is verified there, not here.
  it('opens the span tooltip while the pointer is over the row', () => {
    renderRow();
    const row = rowElement();

    expect(tooltipText()).toBeNull();

    fireEvent.mouseEnter(row, { clientX: 40, clientY: 12 });
    expect(tooltipText()).toBe('GET /api/cart');
    // The subtitle is only truncated in the row; the tooltip carries it whole.
    expect(screen.getByText('frontend', { selector: 'p' })).toBeTruthy();

    fireEvent.mouseLeave(row);
    expect(tooltipText()).toBeNull();
  });

  it('stacks the subtitle under the label', () => {
    renderRow();

    const label = screen.getByText('GET /api/cart', { selector: 'div' });
    const subtitle = screen.getByText('frontend', { selector: 'div' });
    // Same box, subtitle second — the styling that subdues it against the
    // label is a token pair, which the stylesheet resolves in a real browser.
    expect(subtitle.parentElement).toBe(label.parentElement);
    expect(label.nextElementSibling).toBe(subtitle);
  });

  it('leaves the second line off a one-line waterfall', () => {
    renderRow({ isTwoLine: false });

    expect(screen.queryByText('frontend', { selector: 'div' })).toBeNull();
  });
});
