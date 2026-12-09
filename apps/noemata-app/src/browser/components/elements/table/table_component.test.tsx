// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { MouseEvent, ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import { tableCellKey } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_cell_key.ts';
import type { ElementTableInput } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import { buildFieldPredicate } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_local_filter.ts';
import { DocumentSurfaceContext } from '../document_surface_context.tsx';
import { TableComponent } from './table_component.tsx';

afterEach(() => {
  cleanup();
});

type TableProps = ComponentProps<ElementTableInput>;

/** Fixture children, with rows written positionally rather than keyed. */
type FixtureChildren = Partial<Omit<TableProps['children'], 'rows'>> & { rows?: ReactNode[][] };

function baseElement(
  overrides: Partial<Omit<TableProps, 'children'>> & { children?: FixtureChildren } = {},
): TableProps {
  const { children, ...rest } = overrides;
  const { rows = [[]], header, ...restChildren } = children ?? {};
  const width = Math.max(0, ...rows.map((cells) => cells.length));
  // Match the header count to the widest row when a test omits headers.
  const headers =
    header !== undefined && header.length > 0
      ? header
      : Array.from({ length: width }, (_, index) => <span key={index} />);
  return {
    density: 'comfortable',
    rowHeight: '1',
    columnTracks: headers.map(() => 1),
    columnWidths: headers.map(() => null),
    ...rest,
    children: {
      header: headers,
      rows: rows.map((cells) =>
        Object.fromEntries(cells.map((cell, index) => [tableCellKey(index), cell])),
      ),
      detail: null,
      rowLinks: null,
      pagination: null,
      ...restChildren,
    },
  };
}

function renderTable(
  input: TableProps,
  { documentSurface = false }: { documentSurface?: boolean } = {},
) {
  return render(
    <ChakraProvider value={defaultSystem}>
      <DocumentSurfaceContext.Provider value={documentSurface}>
        <TableComponent {...input} />
      </DocumentSurfaceContext.Provider>
    </ChakraProvider>,
  );
}

/** The stylesheet rule text Chakra emitted for the classes on `el`. */
function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

/** Returns the reservation wrapper's min-height declaration, or an empty string. */
function reservedHeight(container: HTMLElement): string {
  const wrapper = container.querySelector('table')!.parentElement!;
  return /min-height:([^;}]*)/.exec(stylesFor(wrapper))?.[1] ?? '';
}

/**
 * Stubs element measurements to report vertical overflow. `widths` sets the
 * content and viewport widths, which are equal by default.
 */
function stubOverflow(widths = { offsetWidth: 800, clientWidth: 800 }) {
  const measurements = { offsetHeight: 500, clientHeight: 300, ...widths };
  const names = Object.keys(measurements) as Array<keyof typeof measurements>;
  const descriptors = names.map(
    (name) => [name, Object.getOwnPropertyDescriptor(HTMLElement.prototype, name)] as const,
  );
  for (const name of names) {
    Object.defineProperty(HTMLElement.prototype, name, {
      configurable: true,
      get: () => measurements[name],
    });
  }
  return {
    restore() {
      for (const [name, descriptor] of descriptors) {
        if (descriptor) {
          Object.defineProperty(HTMLElement.prototype, name, descriptor);
        } else {
          delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
        }
      }
    },
  };
}

describe('TableComponent', () => {
  it('does not call onRowClick when a click bubbles up from a cell-level <button>', () => {
    const onRowClick = vi.fn();
    const onButtonClick = vi.fn();

    const { getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [
            [
              <button type="button" data-testid="inner-btn" key="b" onClick={onButtonClick}>
                Delete
              </button>,
            ],
          ],
          detail: null,
          pagination: null,
        },
      }),
    );

    fireEvent.click(getByTestId('inner-btn'));
    expect(onButtonClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('does not call onRowClick when a click bubbles up from a cell-level <a>', () => {
    const onRowClick = vi.fn();
    const onLinkClick = vi.fn((event: MouseEvent) => event.preventDefault());

    const { getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [
            [
              <a href="https://example.com" data-testid="inner-link" key="a" onClick={onLinkClick}>
                Go
              </a>,
            ],
          ],
          detail: null,
          pagination: null,
        },
      }),
    );

    fireEvent.click(getByTestId('inner-link'));
    expect(onLinkClick).toHaveBeenCalledTimes(1);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('still calls onRowClick when the click target is the row itself (non-interactive cell)', () => {
    const onRowClick = vi.fn();

    const { getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [
            [
              <span data-testid="cell-text" key="c">
                Alice
              </span>,
            ],
          ],
          detail: null,
          pagination: null,
        },
      }),
    );

    fireEvent.click(getByTestId('cell-text'));
    expect(onRowClick).toHaveBeenCalledWith(0);
  });

  it('does not preventDefault Space inside a cell-level <input>', () => {
    const onRowClick = vi.fn();

    const { getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [[<input data-testid="cell-input" key="i" />]],
          detail: null,
          pagination: null,
        },
      }),
    );

    const input = getByTestId('cell-input');
    const event = fireEvent.keyDown(input, { key: ' ' });

    expect(event).toBe(true);
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('does not call onRowClick when Enter is pressed on a cell-level <button>', () => {
    const onRowClick = vi.fn();

    const { getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [
            [
              <button type="button" data-testid="inner-btn" key="b">
                Activate
              </button>,
            ],
          ],
          detail: null,
          pagination: null,
        },
      }),
    );

    fireEvent.keyDown(getByTestId('inner-btn'), { key: 'Enter' });
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('Enter on the row itself activates onRowClick', () => {
    const onRowClick = vi.fn();

    const { container } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [[<span key="c">Alice</span>]],
          detail: null,
          pagination: null,
        },
      }),
    );

    const row = container.querySelector('tr[tabindex="0"]');
    expect(row).not.toBeNull();
    fireEvent.keyDown(row!, { key: 'Enter' });
    expect(onRowClick).toHaveBeenCalledWith(0);
  });

  it('does not call onRowClick for a click inside a surface a cell portals out of the row', () => {
    const onRowClick = vi.fn();

    const { container, getByTestId } = renderTable(
      baseElement({
        rowAriaHasPopup: 'dialog',
        onRowClick,
        children: {
          header: [],
          rows: [
            [
              <span key="c">
                Alice
                {createPortal(
                  <div data-testid="overlay-body">
                    <span data-testid="overlay-text">span detail</span>
                  </div>,
                  document.body,
                )}
              </span>,
            ],
          ],
          detail: null,
          pagination: null,
        },
      }),
    );

    // The overlay renders inside the row in the React tree but outside it in the
    // DOM — the shape that makes React deliver its events to the row.
    const row = container.querySelector('tr[tabindex="0"]');
    expect(row!.contains(getByTestId('overlay-body'))).toBe(false);

    fireEvent.click(getByTestId('overlay-text'));
    expect(onRowClick).not.toHaveBeenCalled();

    fireEvent.keyDown(getByTestId('overlay-text'), { key: 'Enter' });
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it('keeps the header when there are no rows', () => {
    const { getByText } = renderTable(
      baseElement({
        children: {
          header: [<span key="h">Service</span>],
          rows: [],
          detail: null,
          pagination: null,
        },
      }),
    );

    // The column header stays visible above the empty state.
    expect(getByText('Service')).toBeTruthy();
  });

  it('renders the empty state it was handed, in a full-width row', () => {
    const { getByText } = renderTable(
      baseElement({
        children: {
          header: [<span key="h">Service</span>],
          rows: [],
          detail: null,
          pagination: null,
          empty: (
            <a href="/docs" key="cta">
              Setup docs
            </a>
          ),
        },
      }),
    );

    expect(getByText('Setup docs')).toBeTruthy();
  });

  it('makes sortable headers interactive and fires onSort with the column id', () => {
    const onSort = vi.fn();
    const { getByText } = renderTable(
      baseElement({
        sort: {
          columns: ['name', null],
          onSort,
        },
        children: {
          header: [<span key="n">Name</span>, <span key="g">Greeting</span>],
          rows: [],
          detail: null,
          pagination: null,
        },
      }),
    );

    // The sortable header (column id 'name') fires onSort.
    fireEvent.click(getByText('Name'));
    expect(onSort).toHaveBeenCalledWith('name');

    // The non-sortable header (null column) does not.
    onSort.mockClear();
    fireEvent.click(getByText('Greeting'));
    expect(onSort).not.toHaveBeenCalled();
  });

  it('marks the active sorted header with aria-sort matching the direction', () => {
    const { getByText } = renderTable(
      baseElement({
        sort: {
          column: 'name',
          direction: 'DESC',
          columns: ['name', 'age'],
          onSort: vi.fn(),
        },
        children: {
          header: [<span key="n">Name</span>, <span key="a">Age</span>],
          rows: [],
          detail: null,
          pagination: null,
        },
      }),
    );

    const activeHeader = getByText('Name').closest('th');
    const inactiveHeader = getByText('Age').closest('th');
    expect(activeHeader?.getAttribute('aria-sort')).toBe('descending');
    // Sortable but not active → 'none'.
    expect(inactiveHeader?.getAttribute('aria-sort')).toBe('none');
  });

  it('shows a read-only sort indicator with inert headers when onSort is absent', () => {
    const { getByText } = renderTable(
      baseElement({
        // Read-only sort: column/direction present, but no `onSort`.
        sort: {
          column: 'name',
          direction: 'ASC',
          columns: ['name', 'age'],
        },
        children: {
          header: [<span key="n">Name</span>, <span key="a">Age</span>],
          rows: [],
          detail: null,
          pagination: null,
        },
      }),
    );

    const activeHeader = getByText('Name').closest('th');
    // The indicator still reflects the active sort…
    expect(activeHeader?.getAttribute('aria-sort')).toBe('ascending');
    // …but the header is inert (not focusable, no click handler).
    expect(activeHeader?.getAttribute('tabindex')).toBeNull();
    fireEvent.click(getByText('Name'));
    // No throw, nothing to assert — the click is a no-op.
  });

  it('renders one anchor per row in link mode', () => {
    const { getAllByRole } = renderTable(
      baseElement({
        children: {
          header: [<span key="h">Name</span>],
          rows: [[<span key="c0">Alice</span>], [<span key="c1">Bob</span>]],
          rowLinks: [
            <a key="l0" href="/users/Alice">
              Alice
            </a>,
            <a key="l1" href="/users/Bob">
              Bob
            </a>,
          ],
        },
      }),
    );

    const anchors = getAllByRole('link');
    expect(anchors).toHaveLength(2);
    expect(anchors[0].getAttribute('href')).toBe('/users/Alice');
    expect(anchors[1].getAttribute('href')).toBe('/users/Bob');
    // Each row overlay anchor lives on its own row (relative-positioned <tr>).
    expect(anchors[0].closest('tr')).not.toBe(anchors[1].closest('tr'));
    // The anchor is the row's tab stop.
    expect(anchors[0].closest('tr')?.getAttribute('tabindex')).toBeNull();
  });

  it('opens the row triggerable on an unmodified click of a peek row and follows the link otherwise', () => {
    const onRowClick = vi.fn();
    const { getAllByRole } = renderTable(
      baseElement({
        onRowClick,
        rowAriaHasPopup: 'dialog',
        children: {
          header: [<span key="h">Name</span>],
          rows: [[<span key="c0">Alice</span>], [<span key="c1">Bob</span>]],
          rowLinks: [
            <a key="l0" href="/users/Alice">
              Alice
            </a>,
            <a key="l1" href="/users/Bob">
              Bob
            </a>,
          ],
        },
      }),
    );
    const [, bob] = getAllByRole('link');
    // `fireEvent` returns false when a handler cancelled the event.
    const outcome = (init: MouseEventInit) => ({
      navigates: fireEvent.click(bob, init),
      activations: onRowClick.mock.calls.splice(0),
    });

    expect({
      plain: outcome({}),
      meta: outcome({ metaKey: true }),
      ctrl: outcome({ ctrlKey: true }),
      shift: outcome({ shiftKey: true }),
      middle: outcome({ button: 1 }),
    }).toEqual({
      plain: { navigates: false, activations: [[1]] },
      meta: { navigates: true, activations: [] },
      ctrl: { navigates: true, activations: [] },
      shift: { navigates: true, activations: [] },
      middle: { navigates: true, activations: [] },
    });
    const row = bob.closest('tr');
    expect(row?.getAttribute('tabindex')).toBeNull();
    expect(row?.getAttribute('aria-haspopup')).toBe('dialog');
  });

  it('keeps a cell-level link clickable above the row-link overlay', () => {
    const onCellLinkClick = vi.fn((event: MouseEvent) => event.preventDefault());
    const { getByTestId, getAllByRole } = renderTable(
      baseElement({
        children: {
          header: [<span key="h">Name</span>],
          rows: [
            [
              <a
                href="https://example.com"
                data-testid="cell-link"
                key="c"
                onClick={onCellLinkClick}
              >
                Detail
              </a>,
            ],
          ],
          rowLinks: [
            <a key="l0" href="/users/Alice">
              Alice
            </a>,
          ],
        },
      }),
    );

    // Both the cell link and the row overlay anchor are present…
    expect(getAllByRole('link')).toHaveLength(2);
    // …and the cell link still receives its own clicks.
    fireEvent.click(getByTestId('cell-link'));
    expect(onCellLinkClick).toHaveBeenCalledTimes(1);
  });

  it('reserves a full page of rows so a short page keeps its footprint', () => {
    const { container } = renderTable(baseElement({ density: 'comfortable', reservedRows: 10 }));

    // Header height is 9 units; each comfortable row is 12 units.
    expect(reservedHeight(container)).toBe('calc(var(--chakra-spacing-1) * (9 + 120))');
  });

  it('caps a scrollable body only when its height is bounded', () => {
    const box = (container: HTMLElement) =>
      container.querySelector('table')!.parentElement!.parentElement!.parentElement!;
    const bounded = renderTable(baseElement({ scrollable: true, boundedHeight: true }));
    const unbounded = renderTable(baseElement({ scrollable: true }));
    const document = renderTable(baseElement({ scrollable: true, boundedHeight: true }), {
      documentSurface: true,
    });
    expect({
      bounded: /max-height/.test(stylesFor(box(bounded.container))),
      unbounded: /max-height/.test(stylesFor(box(unbounded.container))),
      document: /max-height/.test(stylesFor(box(document.container))),
    }).toEqual({ bounded: true, unbounded: false, document: false });
  });

  it('lays a progress column on three grid columns shared by the header and every row', () => {
    const { container } = renderTable(
      baseElement({
        columnTracks: [1, 3],
        columnWidths: [null, null],
        children: {
          header: [<span key="a">Table</span>, <span key="b">On disk</span>],
          rows: [
            [<span key="1a" />, <span key="1b" />],
            [<span key="2a" />, <span key="2b" />],
          ],
        },
      }),
    );

    const table = container.querySelector('table')!;
    expect(table.style.gridTemplateColumns).toBe(
      'minmax(max-content, 1fr) minmax(0, max-content) minmax(1.5rem, 2fr) minmax(0, max-content)',
    );
    const spans = Array.from(container.querySelectorAll('th, td')).map(
      (cell) => /grid-column:([^;}]*)/.exec(stylesFor(cell))?.[1],
    );
    expect(spans).toEqual(['span 1', 'span 3', 'span 1', 'span 3', 'span 1', 'span 3']);
  });

  it('hides the part of the next row below the last whole one when the rows overflow', () => {
    // The trailing strip covers the unused space after the last whole row.
    const { container, unmount } = renderTable(baseElement({ density: 'condensed' }));
    expect(container.querySelector('[aria-hidden]')).toBeNull();
    unmount();

    const overflow = stubOverflow();
    try {
      const { container: overflowing } = renderTable(baseElement({ density: 'condensed' }));
      const strip = overflowing.querySelector('[aria-hidden]')!;
      expect(stylesFor(strip)).toContain('position:sticky');
    } finally {
      overflow.restore();
    }
  });

  it('sizes the trailing strip to the table only when the table is wider than the scroll area', () => {
    const stripWidth = (widths: { offsetWidth: number; clientWidth: number }) => {
      const overflow = stubOverflow(widths);
      try {
        const { container, unmount } = renderTable(baseElement({ density: 'condensed' }));
        const strip = container.querySelector<HTMLElement>('[aria-hidden]')!;
        const width = strip.style.width;
        unmount();
        return width;
      } finally {
        overflow.restore();
      }
    };

    expect({
      // The rounded table width exceeds the scroll area's fractional width.
      fits: stripWidth({ offsetWidth: 801, clientWidth: 800 }),
      wider: stripWidth({ offsetWidth: 1200, clientWidth: 800 }),
    }).toEqual({ fits: '', wider: '1200px' });
  });

  it('paints the sticky header in the surface the table sits on and snaps scrolling to rows', () => {
    const { container } = renderTable(baseElement({ density: 'condensed' }));

    const headerRow = container.querySelector('thead tr')!;
    expect(stylesFor(headerRow)).toContain('background:var(--surface, var(--chakra-colors-bg))');
    const scrollArea = container.querySelector('table')!.parentElement!.parentElement!;
    expect(stylesFor(scrollArea)).toContain('scroll-snap-type:y mandatory');
  });

  it('drops the reservation on a document surface so the table sizes to its rows', () => {
    const { container } = renderTable(baseElement({ density: 'comfortable', reservedRows: 10 }), {
      documentSurface: true,
    });

    expect(reservedHeight(container)).toBe('');
  });
});

describe('lazy cell filter menus', () => {
  it('loads scope on open and uses the resolved actions in the open menu', async () => {
    const onOpen = vi.fn();
    const onApply = vi.fn();
    const local = {
      column: 'Service',
      value: 'web',
      filter: {
        active: false,
        table: buildFieldPredicate('Service', 'Service', 'eq', { value: 'web', type: 'string' }),
      },
      exclude: {
        active: false,
        table: buildFieldPredicate('Service', 'Service', 'neq', { value: 'web', type: 'string' }),
      },
    };
    const input = baseElement({
      children: {
        header: [<span key="service">Service</span>],
        rows: [[<span key="web">web</span>]],
      },
      cellFilters: [[local]],
      filtersPending: true,
      onFilterMenuOpenChange: onOpen,
      onApplyCellFilter: onApply,
    });
    const ui = renderTable(input);
    expect(onOpen).not.toHaveBeenCalled();
    fireEvent.click(ui.getByRole('button', { name: 'Filter actions for web' }));
    await waitFor(() => expect(ui.getByText('Loading filters…')).toBeDefined());
    expect(onOpen.mock.calls).toEqual([[true]]);
    expect(ui.queryByText('Filter to this value')).toBeNull();
    const frame = {
      column: 'Service',
      value: 'web',
      filter: {
        active: false,
        frame: { column: 'Service', value: 'web', operator: 'eq' as const, tables: ['logs'] },
      },
      exclude: {
        active: false,
        frame: { column: 'Service', value: 'web', operator: 'neq' as const, tables: ['logs'] },
      },
    };
    ui.rerender(
      <ChakraProvider value={defaultSystem}>
        <DocumentSurfaceContext.Provider value={false}>
          <TableComponent {...input} filtersPending={false} cellFilters={[[frame]]} />
        </DocumentSurfaceContext.Provider>
      </ChakraProvider>,
    );
    await waitFor(() => expect(ui.queryByText('Loading filters…')).toBeNull());
    const item = ui.getByText('Filter to this value');
    fireEvent.pointerMove(item, { pointerType: 'mouse', clientX: 10, clientY: 10 });
    await waitFor(() => expect(item.hasAttribute('data-highlighted')).toBe(true));
    fireEvent.click(item);
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(frame.filter));
    ui.unmount();
    expect(onOpen.mock.calls.at(-1)).toEqual([false]);
  });
});
