import { Box, Flex, Table } from '@chakra-ui/react';
import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent, UIEvent } from 'react';
import { useContext, useEffect, useRef, useState } from 'react';
import { LuChevronDown, LuChevronUp, LuFilter } from 'react-icons/lu';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import { tableCellKey } from '@noemata/frames/shared/blocks/nodes/blocks/table/table_cell_key.ts';
import type {
  ElementTable,
  ElementTableSort,
} from '@noemata/frames/shared/blocks/nodes/blocks/table/table_element.ts';
import { HeaderChip } from '../../../ui/header_chip.tsx';
import { resolveTintedSurface, surfaceStyles } from '../tinted_surface.ts';
import { TintedSurfaceProvider } from '../tinted_surface_provider.tsx';
import {
  claimPeekClick,
  LINK_OVERLAY_ATTR,
  STRETCHED_LINK_CSS,
  targetsStretchedLink,
} from '../util/stretched_link.ts';
import { LinkOverlay } from '../util/link_overlay.tsx';
import { rowsRemainder, stepsLength, wholeRowsHeight } from '../util/steps.ts';
import { useOverflowsBlock } from '../util/use_overflows_block.ts';
import {
  tableColumnSpan,
  tableColumnsTemplate,
  trackChildStyles,
  type TableColumnTracks,
} from '../util/track_children.ts';
import { DocumentSurfaceContext } from '../document_surface_context.tsx';
import type { CellFilterMenuState } from './table_cell_filter.ts';
import { CellFilterMenu } from './table_cell_filter_menu.tsx';
import { moveDisplayed } from './table_columns.ts';
import { HeaderMenu, type HeaderMenuState } from './table_header_menu.tsx';
import { TABLE_HOVER_REVEAL_CSS } from './table_hover_reveal.ts';
import { HoverActionsTrigger } from './table_menus.tsx';

/**
 * Default height for `overflow: { scroll: {} }` mode. Picked
 * conservatively — fits ~12 compact rows — so a scroll-mode table
 * has a stable footprint regardless of result size. When
 * `@expr/live_query` arrives we can revisit this.
 */
const SCROLL_DEFAULT_MAX_HEIGHT = stepsLength(100);

/**
 * Pixel tolerance for "at-edge" detection. Browsers report
 * fractional scroll offsets after CSS zoom / DPR rounding, so the
 * exact `scrollTop === 0` check would miss the top by sub-pixel
 * amounts on some setups.
 */
const SCROLL_EDGE_TOLERANCE_PX = 1;

/**
 * Body and header heights for each density, in 4px steps.
 */
const DENSITY_UNITS = {
  comfortable: { row: 12, header: 9 },
  condensed: { row: 8, header: 6 },
} as const;

/** Converts 4px steps to a CSS length. */
const unitsLength = stepsLength;

/**
 * Surface color used by the sticky header and trailing strip.
 */
const TABLE_SURFACE = 'var(--surface, var(--chakra-colors-bg))';

/**
 * Defines table rows as subgrids of the table's columns.
 */
const TABLE_GRID_CSS = {
  display: 'grid',
  '& thead, & tbody': { display: 'contents' },
  '& tr': {
    display: 'grid',
    gridColumn: '1 / -1',
    gridTemplateColumns: 'subgrid',
  },
  '& thead tr': { minHeight: unitsLength('var(--table-header-units)') },
  '& tbody tr': { minHeight: unitsLength('var(--table-row-units)'), scrollSnapAlign: 'start' },
} as const;

/**
 * Clips plain text to one line with an ellipsis when it exceeds the column
 * width. `columnWidths` determines the column width. Header cells use this
 * style because text columns can shrink below their labels' widths.
 */
const TABLE_CELL_TEXT_CSS = {
  minWidth: 0,
  '& p': { minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
} as const;

/**
 * Sort-indicator icons. Static `react-icons/lu` imports, like the rest of the
 * app's chrome: routing a fixed name through the data-driven resolver would
 * make every table pull the whole 603 kB Lucide barrel (see `LucideIcon`) —
 * these six chrome icons were the only reason a table-only dashboard loaded it
 * at all.
 */
const SORT_INDICATOR_ASC = <LuChevronUp />;
const SORT_INDICATOR_DESC = <LuChevronDown />;

/**
 * Selector for elements whose own click/key handling should suppress
 * the row-level activation — anything natively or semantically
 * interactive that a user can reach inside a cell.
 */
const INTERACTIVE_DESCENDANT_SELECTOR =
  'a[href], button, input, select, textarea, label, summary, ' +
  '[role="button"], [role="link"], [role="checkbox"], [role="switch"], ' +
  '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"], ' +
  '[role="option"], [role="tab"]';

/**
 * Row-link mode CSS (applied to each `<tr>` that carries a `@block/link`
 * `click`): the shared stretched-link pattern (see `STRETCHED_LINK_CSS`),
 * plus the table-specific rule that raises genuinely interactive cell
 * content (links, buttons, inputs…) above the overlay so it stays
 * clickable. Plain cell text sits below the overlay, so clicking it
 * activates the row link. (As with any stretched link, text selection over
 * plain cells is suppressed.)
 */
const ROW_LINK_CSS = {
  ...STRETCHED_LINK_CSS,
  [`& :is(${INTERACTIVE_DESCENDANT_SELECTOR}):not([${LINK_OVERLAY_ATTR}] *)`]: {
    position: 'relative',
    zIndex: 2,
  },
} as const;

/**
 * Returns true when the event is not the row's own activation, so row-level
 * activation must suppress. Three ways that happens:
 *
 * - something already handled it (`defaultPrevented`);
 * - it came from a surface that only *renders* inside the row in the React
 *   tree — a drawer (or menu, tooltip, …) opened by an activator authored in a
 *   cell. Such a surface portals its DOM elsewhere, and React propagates
 *   synthetic events along the React tree, so a click anywhere inside it
 *   reaches this row. A real row event always targets the row's own DOM
 *   subtree, which is what `contains` checks;
 * - it came from an interactive descendant (link, button, input, …), which
 *   owns the click, so a click on a cell link doesn't also open the row drawer.
 */
function shouldSuppressRowActivation(event: {
  target: EventTarget | null;
  currentTarget: Element;
  defaultPrevented: boolean;
}): boolean {
  if (event.defaultPrevented) {
    return true;
  }
  const target = event.target;
  if (!(target instanceof Element) || target === event.currentTarget) {
    return false;
  }
  if (!event.currentTarget.contains(target)) {
    return true;
  }
  const interactive = target.closest(INTERACTIVE_DESCENDANT_SELECTOR);
  return interactive !== null && interactive !== event.currentTarget;
}

/**
 * `aria-sort` value for a header, given the active sort. `undefined`
 * leaves the attribute off entirely (non-sortable headers).
 */
function headerAriaSort(
  sort: ElementTableSort | undefined,
  columnId: string | null,
): 'ascending' | 'descending' | 'none' | undefined {
  if (!sort || columnId === null) {
    return undefined;
  }
  if (sort.column !== columnId) {
    return 'none';
  }
  return sort.direction === 'DESC' ? 'descending' : 'ascending';
}

/**
 * Table element component.
 *
 * Receives structured children from the table reducer:
 * - `header: React.ReactNode[]` — one pre-rendered node per column header
 * - `rows: Array<Record<string, React.ReactNode>>` — one record per body
 *   row, each cell under its `tableCellKey`. The row iterates `header` and
 *   reads each cell by key, so a cell whose block reduces to several nodes
 *   stays inside its own column.
 * - `detail: React.ReactNode | null` — the row-scoped triggerable
 *   surface (e.g. a drawer) when a row is selected. The triggerable's
 *   component portals itself, so the table just keeps it mounted while
 *   present.
 * - `rowLinks: React.ReactNode[] | null` — one pre-rendered anchor per
 *   body row when the row trigger has a `link`. Each row stretches its
 *   anchor to cover the whole row (see `ROW_LINK_CSS`), making the row a
 *   real link.
 * - `pagination: React.ReactNode | null` — the page-control footer in
 *   `overflow: { paginate: {} }` mode.
 * - `empty?: React.ReactNode` — the authored empty-state CTA, present only
 *   when the block authored `empty.block` and the result has no rows;
 *   rendered under the empty message (which `empty.message` overrides).
 *
 * Rows have three interaction modes:
 * - `onRowClick` (drawer triggerable): clicking a row activates the detail
 *   surface. Clicks and key activations whose target is a focusable
 *   descendant of a cell are ignored so a cell's own interactive content
 *   stays uncontaminated by row-level activation.
 * - `rowLinks` (link): each row is a real anchor via the stretched-link
 *   overlay, so it keeps native link semantics (copy address, open in a new
 *   tab/window, keyboard focus).
 * - both (peek): each row is a real anchor, and a click or Enter on it without
 *   a modifier key activates the detail surface in place of navigating (see
 *   `claimPeekClick`). The anchor is the row's tab stop.
 *
 * Height behaviour: the root is a `height: 100%` flex column whose scroll area
 * grows (`flex: 1`). In any definite-height container (a fixed grid cell, a
 * sized box) it fills and the body scrolls under a sticky header; in an
 * auto-height container (stack/row/column) `height: 100%` resolves to `auto`,
 * so it sizes to its rows. It is height-filling (never slot-height-reserved),
 * so it forgoes settled-height recall in exchange for filling its container.
 * `scrollable` (`overflow: { scroll: {} }`) enables vertical scrolling.
 * `boundedHeight` caps the body at a fixed `maxH`; without it, the body shows
 * every row and the surrounding surface scrolls.
 *
 * In pagination mode, `reservedRows` reserves a full page's body height (via a
 * wrapper inside the scroll area) so paging to a short last page doesn't shrink
 * the table — see the reservation note at the wrapper. On a document surface
 * (`DocumentSurfaceContext`, i.e. a notebook) the reservation is dropped and the
 * table sizes to its rows.
 */
export const TableComponent: ComponentElement<ElementTable> = ({
  density,
  rowHeight,
  columnTracks,
  columnWidths,
  children,
  onRowClick,
  rowAriaHasPopup,
  expandedRowIdx,
  sort,
  columns,
  reservedRows,
  boundedHeight,
  scrollable,
  onScrollTop,
  onScrollBottom,
  cellFilters,
  onApplyCellFilter,
  onFilterMenuOpenChange,
  filtersPending,
  tableLocalFilters,
  onRemoveTableLocalFilter,
  cellBackgrounds,
}) => {
  // Scale row and header heights for two-line cells, keeping them on the 4px step.
  const rowHeightMultiplier = Number(rowHeight);
  const { viewportRef, contentRef, overflows, contentWidth } = useOverflowsBlock();
  const { row: baseRow, header: baseHeader } = DENSITY_UNITS[density];
  const rowUnits = Math.round(baseRow * rowHeightMultiplier);
  const headerUnits = Math.round(baseHeader * rowHeightMultiplier);
  const { columns: columnSelector, header, rows, detail, rowLinks, pagination } = children;

  // The table shares one quick menu per kind — a cell menu and a header menu —
  // anchored at whichever trigger opened it, and at most one is open.
  const [menu, setMenu] = useState<
    { cell: CellFilterMenuState } | { header: HeaderMenuState } | null
  >(null);
  const cellMenuOpen = menu !== null && 'cell' in menu;
  const cellMenu = menu !== null && 'cell' in menu ? menu.cell : null;
  const currentTarget = cellMenu ? cellFilters?.[cellMenu.row]?.[cellMenu.column] : undefined;
  // A row refresh or column reorder must not change the value the open menu filters.
  const menuTarget =
    currentTarget &&
    cellMenu &&
    currentTarget.column === cellMenu.target.column &&
    Object.is(currentTarget.value, cellMenu.target.value)
      ? currentTarget
      : undefined;

  useEffect(() => {
    if (!cellMenuOpen) {
      return;
    }
    onFilterMenuOpenChange?.(true);
    return () => onFilterMenuOpenChange?.(false);
  }, [cellMenuOpen, onFilterMenuOpenChange]);

  const closeMenu = () => setMenu(null);
  // Header drag-and-drop reorder: the header being dragged and the one it is
  // over, both as display positions.
  const [drag, setDrag] = useState<{ from: number; over: number | null } | null>(null);

  // Drag-and-drop props for a header, present only when columns are writable.
  const dragProps = (colIdx: number) =>
    columns === undefined
      ? {}
      : {
          draggable: true,
          onDragStart: (event: DragEvent<HTMLTableCellElement>) => {
            event.dataTransfer.effectAllowed = 'move';
            setDrag({ from: colIdx, over: null });
          },
          onDragOver: (event: DragEvent<HTMLTableCellElement>) => {
            // Only a header drag is a drop target; a foreign drag (a file)
            // passes through.
            if (drag !== null) {
              event.preventDefault();
              event.dataTransfer.dropEffect = 'move';
              setDrag({ from: drag.from, over: colIdx });
            }
          },
          onDrop: (event: DragEvent<HTMLTableCellElement>) => {
            event.preventDefault();
            if (drag !== null && drag.from !== colIdx) {
              columns.onChange(moveDisplayed(columns, drag.from, colIdx));
            }
            setDrag(null);
          },
          onDragEnd: () => setDrag(null),
        };

  // `onRowClick` activates a triggerable such as a drawer, and `rowLinks` makes
  // each row a real anchor. A peek has both.
  const hasRowClick = onRowClick !== undefined;

  // Edge-detection state. We only invoke the listeners on
  // *transition* into an edge (false → true) so a user parked at
  // the bottom doesn't flood `@expr/live_query` with re-triggers.
  const atTopRef = useRef<boolean>(false);
  const atBottomRef = useRef<boolean>(false);

  const handleRowClick = (rowIdx: number) => (event: MouseEvent<HTMLTableRowElement>) => {
    if (targetsStretchedLink(event)) {
      if (claimPeekClick(event)) {
        onRowClick!(rowIdx);
      }
      return;
    }
    if (shouldSuppressRowActivation(event)) {
      return;
    }
    onRowClick!(rowIdx);
  };

  const handleRowKeyDown = (rowIdx: number) => (event: KeyboardEvent<HTMLTableRowElement>) => {
    if (event.key !== 'Enter' && event.key !== ' ') {
      return;
    }
    if (shouldSuppressRowActivation(event)) {
      return;
    }
    event.preventDefault();
    onRowClick!(rowIdx);
  };

  const handleHeaderKeyDown =
    (columnId: string) => (event: KeyboardEvent<HTMLTableCellElement>) => {
      if (event.key !== 'Enter' && event.key !== ' ') {
        return;
      }
      event.preventDefault();
      sort?.onSort?.(columnId);
    };

  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const atTop = el.scrollTop <= SCROLL_EDGE_TOLERANCE_PX;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= SCROLL_EDGE_TOLERANCE_PX;

    if (atTop && !atTopRef.current) {
      onScrollTop?.();
    }
    if (atBottom && !atBottomRef.current) {
      onScrollBottom?.();
    }
    atTopRef.current = atTop;
    atBottomRef.current = atBottom;
  };

  const isEmpty = rows.length === 0;

  // In pagination mode, reserve the body's height for a full page so a short
  // last page keeps the same footprint (no jump when paging). The reservation
  // wraps the table *inside* the scroll area: in a content-sized container it
  // acts as a min-height floor, and in a definite-height container (a grid
  // cell) the scroll area's `overflow:auto` absorbs the extra as scroll — so
  // it never overflows the cell. Skipped when empty (a 0-row result has no
  // pages to jump between, so it stays compact), and on a document surface (a
  // notebook), where reserved blank space is a hole in the page.
  const documentSurface = useContext(DocumentSurfaceContext);
  const reservedHeight =
    reservedRows !== undefined && !isEmpty && !documentSurface
      ? unitsLength(`(${headerUnits} + ${reservedRows * rowUnits})`)
      : undefined;

  // Compute the unused space after the header and whole rows.
  const headerLength = unitsLength(headerUnits);
  const rowLength = unitsLength(rowUnits);
  const remainder = rowsRemainder(rowLength, headerLength);
  // Like the reservation, the cap is dropped on a document surface, where the
  // table sits in the page's flow and sizes to its rows.
  const scrollCap =
    boundedHeight && !documentSurface
      ? wholeRowsHeight(SCROLL_DEFAULT_MAX_HEIGHT, rowLength, headerLength)
      : undefined;

  // Reserve room for the filter trigger in columns with a filterable cell.
  const columnLayouts = columnTracks.map((tracks, colIdx): TableColumnTracks => ({
    tracks,
    width: columnWidths[colIdx] ?? null,
    trigger:
      onApplyCellFilter !== undefined &&
      (cellFilters?.some((rowFilters) => rowFilters[colIdx] != null) ?? false),
  }));

  const hasTableLocalFilters =
    tableLocalFilters !== undefined &&
    tableLocalFilters.length > 0 &&
    onRemoveTableLocalFilter !== undefined;

  return (
    <Box display="flex" flexDirection="column" height="100%" minH="0">
      {hasTableLocalFilters ? (
        <Flex wrap="wrap" gap="xs" mb="sm" flexShrink={0}>
          {tableLocalFilters.map((chip, index) => (
            <HeaderChip
              key={index}
              icon={<LuFilter />}
              label={chip.label}
              title={chip.label}
              onClear={() => onRemoveTableLocalFilter(index)}
            />
          ))}
        </Flex>
      ) : null}
      {/* The scroll area fills the space between the filters and pagination. */}
      <Box flex="1" minH="0" maxH={scrollCap} display="flex" flexDirection="column">
        <Table.ScrollArea
          ref={viewportRef}
          flex="1 1 auto"
          minH="0"
          // Align rows to the top below the sticky header when scrolling stops.
          scrollSnapType="y mandatory"
          scrollPaddingTop={headerLength}
          onScroll={scrollable ? handleScroll : undefined}
        >
          {/* Keep reserved page space below the table and allow wide tables to scroll. */}
          <Box minHeight={reservedHeight} minW="fit-content">
            <Table.Root
              ref={contentRef}
              density={density}
              role="table"
              css={TABLE_GRID_CSS}
              style={
                {
                  gridTemplateColumns: tableColumnsTemplate(
                    columnLayouts,
                    columnSelector !== undefined,
                  ),
                  '--table-row-units': rowUnits,
                  '--table-header-units': headerUnits,
                } as CSSProperties
              }
            >
              <Table.Header role="rowgroup">
                {/* Keep the header row sticky as a unit. */}
                <Table.Row role="row" position="sticky" top="0" zIndex={1} bg={TABLE_SURFACE}>
                  {header.map((headerCell, colIdx) => {
                    const columnId = sort?.columns[colIdx] ?? null;
                    const isSortable = sort !== undefined && columnId !== null;
                    // A read-only sort (no `onSort`) still shows the indicator but
                    // leaves headers inert.
                    const isInteractive = isSortable && sort.onSort !== undefined;
                    const isActive = isSortable && sort.column === columnId;
                    const indicator = isActive
                      ? sort.direction === 'DESC'
                        ? SORT_INDICATOR_DESC
                        : SORT_INDICATOR_ASC
                      : null;
                    const displayed = columns?.displayed[colIdx];
                    const isDropTarget =
                      drag !== null && drag.over === colIdx && drag.from !== colIdx;
                    return (
                      // Match the sticky header to the containing surface.
                      <Table.ColumnHeader
                        key={colIdx}
                        role="columnheader"
                        display="flex"
                        alignItems="center"
                        position={displayed !== undefined ? 'relative' : undefined}
                        gridColumn={`span ${tableColumnSpan(columnLayouts[colIdx])}`}
                        bg={isDropTarget ? 'bg.emphasized' : 'transparent'}
                        opacity={drag?.from === colIdx ? 0.5 : undefined}
                        css={{
                          ...TABLE_CELL_TEXT_CSS,
                          ...(displayed !== undefined && TABLE_HOVER_REVEAL_CSS),
                        }}
                        aria-sort={headerAriaSort(sort, columnId)}
                        tabIndex={isInteractive ? 0 : undefined}
                        cursor={isInteractive ? 'pointer' : undefined}
                        userSelect={isInteractive ? 'none' : undefined}
                        onClick={isInteractive ? () => sort.onSort?.(columnId) : undefined}
                        onKeyDown={isInteractive ? handleHeaderKeyDown(columnId) : undefined}
                        {...dragProps(colIdx)}
                      >
                        {isSortable ? (
                          <Flex align="center" gap="xs" minW="0">
                            {headerCell}
                            {indicator}
                          </Flex>
                        ) : (
                          headerCell
                        )}
                        {displayed !== undefined ? (
                          // Overlay the label's end so a hidden trigger doesn't narrow the label.
                          <Box
                            position="absolute"
                            insetBlock="0"
                            insetInlineEnd="var(--table-cell-padding-x)"
                            display="flex"
                            alignItems="center"
                          >
                            <HoverActionsTrigger
                              label={`Column actions for ${displayed.title}`}
                              onOpen={(rect) => setMenu({ header: { colIdx, rect } })}
                            />
                          </Box>
                        ) : null}
                      </Table.ColumnHeader>
                    );
                  })}
                  {columnSelector !== undefined ? (
                    // Align the column selector with the table's right edge.
                    <Table.ColumnHeader
                      key="columns"
                      role="columnheader"
                      display="flex"
                      alignItems="center"
                      justifyContent="flex-end"
                      bg="transparent"
                      paddingInlineEnd="none"
                    >
                      {columnSelector}
                    </Table.ColumnHeader>
                  ) : null}
                </Table.Row>
              </Table.Header>
              <Table.Body role="rowgroup">
                {children?.empty && (
                  <Table.Row role="row">
                    <Table.Cell
                      role="cell"
                      gridColumn="1 / -1"
                      colSpan={Math.max(header.length + (columnSelector !== undefined ? 1 : 0), 1)}
                    >
                      {children.empty}
                    </Table.Cell>
                  </Table.Row>
                )}
                {rows.map((row, rowIdx) => {
                  const rowLink = rowLinks?.[rowIdx];
                  const isExpanded = hasRowClick && rowIdx === expandedRowIdx;
                  const isInteractiveRow = hasRowClick || rowLink !== undefined;
                  return (
                    <Table.Row
                      key={rowIdx}
                      role="row"
                      position={rowLink !== undefined ? 'relative' : undefined}
                      css={rowLink !== undefined ? ROW_LINK_CSS : undefined}
                      layerStyle={isInteractiveRow ? 'interactive' : undefined}
                      tabIndex={hasRowClick && rowLink === undefined ? 0 : undefined}
                      bg={isExpanded ? 'bg.emphasized' : undefined}
                      aria-haspopup={hasRowClick ? rowAriaHasPopup : undefined}
                      aria-expanded={hasRowClick ? isExpanded : undefined}
                      onClick={hasRowClick ? handleRowClick(rowIdx) : undefined}
                      onKeyDown={hasRowClick ? handleRowKeyDown(rowIdx) : undefined}
                    >
                      {header.map((_, colIdx) => {
                        const cell = row[tableCellKey(colIdx)];
                        // The reducer provides a target for filterable cells.
                        const cellTarget = cellFilters?.[rowIdx]?.[colIdx] ?? null;
                        // Multi-column cells reserve a separate filter-trigger column.
                        const layout = columnLayouts[colIdx];
                        const { tracks, width } = layout;
                        const tracked = tracks > 1;
                        const showFilter = onApplyCellFilter !== undefined && cellTarget !== null;
                        const cellSurface = resolveTintedSurface(
                          cellBackgrounds?.[rowIdx]?.[colIdx],
                        );
                        return (
                          <Table.Cell
                            key={colIdx}
                            role="cell"
                            {...(tracked
                              ? { display: 'grid', gridTemplateColumns: 'subgrid' }
                              : { display: 'flex' })}
                            alignItems="center"
                            gridColumn={`span ${tableColumnSpan(layout)}`}
                            css={{
                              ...surfaceStyles(cellSurface),
                              ...(width !== null && TABLE_CELL_TEXT_CSS),
                              ...(showFilter && TABLE_HOVER_REVEAL_CSS),
                              ...(tracked && trackChildStyles(1)),
                            }}
                          >
                            <TintedSurfaceProvider surface={cellSurface}>
                              {showFilter && tracked ? (
                                <>
                                  {cell}
                                  <Box gridColumn={tracks + 1} alignSelf="center">
                                    <HoverActionsTrigger
                                      label={`Filter actions for ${String(cellTarget.value)}`}
                                      onOpen={(rect) =>
                                        setMenu({
                                          cell: {
                                            target: cellTarget,
                                            rect,
                                            row: rowIdx,
                                            column: colIdx,
                                          },
                                        })
                                      }
                                    />
                                  </Box>
                                </>
                              ) : showFilter ? (
                                // Keep the trigger beside the value while preserving table-cell sizing.
                                <Box
                                  as="span"
                                  display="inline-flex"
                                  alignItems="center"
                                  gap="2xs"
                                  width="full"
                                  minW="0"
                                >
                                  {cell}
                                  <HoverActionsTrigger
                                    label={`Filter actions for ${String(cellTarget.value)}`}
                                    onOpen={(rect) =>
                                      setMenu({
                                        cell: {
                                          target: cellTarget,
                                          rect,
                                          row: rowIdx,
                                          column: colIdx,
                                        },
                                      })
                                    }
                                  />
                                </Box>
                              ) : (
                                cell
                              )}
                              {rowLink !== undefined && colIdx === 0 ? (
                                <LinkOverlay>{rowLink}</LinkOverlay>
                              ) : null}
                            </TintedSurfaceProvider>
                          </Table.Cell>
                        );
                      })}
                      {columnSelector !== undefined ? <Table.Cell role="cell" /> : null}
                    </Table.Row>
                  );
                })}
              </Table.Body>
            </Table.Root>
          </Box>
          {overflows ? (
            <Box
              aria-hidden
              position="sticky"
              bottom="0"
              zIndex={2}
              minW="100%"
              bg={TABLE_SURFACE}
              style={{ height: remainder, width: contentWidth ?? undefined }}
            />
          ) : null}
        </Table.ScrollArea>
      </Box>
      {pagination !== null && (
        <Flex justify="flex-end" mt="sm">
          {pagination}
        </Flex>
      )}
      {/*
       * The active triggerable (drawer) portals its visible UI to the
       * page, so the only thing rendered at this DOM location is the
       * engine's "Loading…" placeholder while its reducer/component
       * lazy-loads on first activation. `hidden` suppresses that flash
       * without affecting the portaled surface.
       */}
      <div hidden>{detail}</div>
      <CellFilterMenu
        state={cellMenu ? { ...cellMenu, target: menuTarget ?? cellMenu.target } : null}
        pending={filtersPending}
        available={menuTarget !== undefined}
        onClose={closeMenu}
        onApplyFilter={onApplyCellFilter}
      />
      {columns !== undefined ? (
        <HeaderMenu
          state={menu !== null && 'header' in menu ? menu.header : null}
          columns={columns}
          onClose={closeMenu}
        />
      ) : null}
    </Box>
  );
};
