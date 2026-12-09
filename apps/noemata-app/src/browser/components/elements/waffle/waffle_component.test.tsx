import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import type {
  ElementWaffleInput,
  WaffleCell,
} from '@noemata/frames/shared/blocks/nodes/blocks/waffle/waffle_element.ts';
import { WaffleComponent } from './waffle_component.tsx';

// @vitest-environment happy-dom

afterEach(() => {
  cleanup();
});

const CELLS: WaffleCell[] = [
  { id: 'a', entity: 'a', label: 'pod-a', group: 'platform', colorValue: null, fillFraction: null },
  { id: 'b', entity: 'b', label: 'pod-b', group: 'platform', colorValue: null, fillFraction: null },
];

function renderWaffle(props: Partial<ComponentProps<ElementWaffleInput>> = {}) {
  const { container } = render(
    <ChakraProvider value={system}>
      <WaffleComponent
        cells={CELLS}
        groups={[{ name: 'platform', count: CELLS.length }]}
        shape="square"
        gap={2}
        fillOrigin="bottom"
        colorKind="categorical"
        totalCount={CELLS.length}
        legend
        {...props}
      />
    </ChakraProvider>,
  );
  const root = container.firstElementChild;
  // Second child of the root: the legend strip leads, the measured area
  // follows. The empty state renders the area alone.
  const body = root?.children[1] ?? root?.firstElementChild;
  if (!root || !body) {
    throw new Error('waffle not rendered');
  }
  return { root, body };
}

/** The emotion rules targeting this element's hashed classes. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

/**
 * Sizing contract: the map fills exactly the height its container grants and
 * falls back to an intrinsic height only where the container has none. A
 * `min-height` floor anywhere in the chain breaks the first half — it outranks
 * the container and overflows the panel body (which then clips or scrolls).
 */
describe('WaffleComponent (sizing)', () => {
  it('fills the container height without a floor that could overflow it', () => {
    const { root } = renderWaffle();
    const css = stylesFor(root);

    expect(css).toContain('height:100%');
    expect(css).not.toContain('min-height');
  });

  it('sizes the plot area with a shrinkable preferred height, not a floor', () => {
    const { body } = renderWaffle();
    const css = stylesFor(body);

    expect(css).toContain('flex:1 1 auto');
    expect(css).toContain('height:360px');
    expect(css).toContain('min-height:0');
  });

  it('gives the empty state the same sizing frame', () => {
    const { root, body } = renderWaffle({ cells: [], groups: [], totalCount: 0 });

    // The positive assertions guard against a vacuous `not.toContain`.
    expect(stylesFor(root)).toContain('height:100%');
    expect(stylesFor(root)).not.toContain('min-height');
    expect(stylesFor(body)).toContain('flex:1 1 auto');
    expect(stylesFor(body)).toContain('height:360px');
  });
});

describe('WaffleComponent (legend)', () => {
  it('renders the legend when a fill column is set', () => {
    const { root } = renderWaffle({ fillColumn: 'share' });

    expect(root.children[0]?.textContent).toContain('share');
  });

  it('hides the legend when `legend` is false', () => {
    const shown = renderWaffle({ fillColumn: 'share' });
    const hidden = renderWaffle({ fillColumn: 'share', legend: false });

    expect(hidden.root.children).toHaveLength(shown.root.children.length - 1);
    expect(hidden.root.textContent).not.toContain('share');
  });
});

describe('WaffleComponent (tooltip)', () => {
  const LONG =
    '@frames/@clickhouse/detectors.workflows.json#error_watchlist b8a6f06b4e23c1d97a5f0e3b6c8d2a41';

  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
      new DOMRect(0, 0, 400, 300),
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function hoverFirstCell(props: Partial<ComponentProps<ElementWaffleInput>>) {
    const { root } = renderWaffle(props);
    const cell = root.querySelector('[data-waffle-cell]');
    if (!cell) {
      throw new Error('no waffle cell rendered');
    }
    fireEvent.mouseEnter(cell, { clientX: 10, clientY: 10 });
  }

  it('titles the header with the cell label, not the entity', () => {
    hoverFirstCell({
      cells: [
        {
          id: 'x',
          entity: LONG,
          label: 'Error watchlist',
          group: null,
          colorValue: 'critical',
          fillFraction: null,
        },
      ],
      groups: [{ name: null, count: 1 }],
      colorColumn: 'Tone',
    });

    expect(screen.getByText('Error watchlist')).toBeTruthy();
    expect(screen.queryByText(LONG)).toBeNull();
  });

  it('keys the colour row by the declared label, falling back to the column name', () => {
    const cells: WaffleCell[] = [
      { id: 'x', entity: 'x', label: 'x', group: null, colorValue: 'critical', fillFraction: null },
    ];
    hoverFirstCell({
      cells,
      groups: [{ name: null, count: 1 }],
      colorColumn: 'Tone',
      colorLabel: 'Severity',
    });
    expect(screen.getByText('Severity')).toBeTruthy();
    expect(screen.queryByText('Tone')).toBeNull();
    cleanup();

    hoverFirstCell({ cells, groups: [{ name: null, count: 1 }], colorColumn: 'Tone' });
    expect(screen.getByText('Tone')).toBeTruthy();
  });

  it('clamps and wraps a long header instead of letting it overflow', () => {
    hoverFirstCell({
      cells: [
        { id: 'x', entity: LONG, label: LONG, group: null, colorValue: null, fillFraction: null },
      ],
      groups: [{ name: null, count: 1 }],
    });

    const css = stylesFor(screen.getByText(LONG));
    expect(css).toContain('overflow-wrap:anywhere');
    expect(css).not.toContain('white-space:nowrap');
  });
});

describe('WaffleComponent (click)', () => {
  it('renders the selected cell detail', () => {
    const { root } = renderWaffle({
      children: {
        detail: <span data-testid="cell-detail" />,
        cellLinks: null,
        groupDetail: null,
        groupLinks: null,
      },
    });
    expect(root.querySelector('[data-testid="cell-detail"]')).not.toBeNull();
  });
});
