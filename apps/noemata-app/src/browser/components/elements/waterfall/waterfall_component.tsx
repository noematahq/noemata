import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Box, Flex, HStack, Input } from '@chakra-ui/react';
import { observeElementOffset, useVirtualizer } from '@tanstack/react-virtual';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementWaterfall } from '@noemata/frames/shared/blocks/nodes/blocks/waterfall/waterfall_element.ts';
import { STEP_PX } from '@noemata/frames/shared/blocks/nodes/blocks/steps.ts';
import { IconButton } from '../../../ui/icon_button.tsx';
import { LegendStrip } from '../util/legend_strip.tsx';
import { useDimensions } from '../util/use_dimensions.ts';
import { useColorMode } from '../../../ui/color_mode/use_color_mode.ts';
import { stepsLength, wholeRowsHeight } from '../util/steps.ts';
import { hasSubtitles, headerLabel, rowHeightFor } from './waterfall.ts';
import { buildWaterfallColors } from './waterfall_color.ts';
import { buildWaterfallTree } from './build_waterfall_tree.ts';
import { collapseRows } from './collapse_rows.ts';
import { computeTreeGuides } from './compute_tree_guides.ts';
import { useWaterfallViewport } from './use_waterfall_viewport.ts';
import { WaterfallMinimap } from './waterfall_minimap.tsx';
import { WaterfallAxis } from './waterfall_axis.tsx';
import { WaterfallTableRow } from './waterfall_table_row.tsx';
import { rowsScrollElement, rowsScrollOffset } from './rows_scroll_element.ts';

const MIN_HEADER_WIDTH = 100;
const MAX_HEADER_WIDTH = 800;
const DEFAULT_COLLAPSE_THRESHOLD = 5;
const MINIMAP_HEIGHT = 48;

/** Immutable toggle: returns a new Set with `id` added or removed. */
function toggleSet(prev: Set<string>, id: string): Set<string> {
  const next = new Set(prev);
  if (next.has(id)) next.delete(id);
  else next.add(id);
  return next;
}

export const WaterfallComponent: ComponentElement<ElementWaterfall> = (props) => {
  const {
    events,
    display,
    onHeaderClick,
    onBarClick,
    collapseThreshold = DEFAULT_COLLAPSE_THRESHOLD,
    matchEvent,
    rowAriaHasPopup,
    expandedId,
    colorChannel,
    children,
  } = props;

  const { colorMode } = useColorMode();
  const isNested = display === undefined || 'nested' in display;

  const isTwoLine = useMemo(() => hasSubtitles(events), [events]);
  const rowHeight = rowHeightFor(isTwoLine);
  const colors = useMemo(
    () => buildWaterfallColors({ events, channel: colorChannel, colorMode }),
    [events, colorChannel, colorMode],
  );

  const [headerWidth, setHeaderWidth] = useState(260);
  const isResizing = useRef(false);

  const handleMouseDownResizer = useCallback((e: React.MouseEvent) => {
    e.preventDefault();
    isResizing.current = true;
    document.body.style.cursor = 'col-resize';
  }, []);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!isResizing.current) return;
      setHeaderWidth(Math.min(MAX_HEADER_WIDTH, Math.max(MIN_HEADER_WIDTH, e.clientX)));
    };
    const onUp = () => {
      isResizing.current = false;
      document.body.style.cursor = '';
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const tree = useMemo(() => buildWaterfallTree(events, display), [events, display]);

  const collapsedRows = useMemo(
    () => collapseRows(tree.rows, collapseThreshold),
    [tree.rows, collapseThreshold],
  );

  /**
   * Maps each event id to its structural parent id, derived from row depth.
   * The most recent row at `depth - 1` is the parent. Used for ancestor-chain
   * traversal when hiding descendants of collapsed nodes and for filter bubbling.
   */
  const structuralParentMap = useMemo(() => {
    const map = new Map<string, string>();
    const depthStack: string[] = [];
    for (const row of collapsedRows) {
      const d = row.depth;
      depthStack[d] = row.event.id;
      if (d > 0 && depthStack[d - 1]) {
        map.set(row.event.id, depthStack[d - 1]);
      }
    }
    return map;
  }, [collapsedRows]);

  const [filterQuery, setFilterQuery] = useState('');
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());
  const [expandedCollapsedIds, setExpandedCollapsedIds] = useState<Set<string>>(new Set());

  const toggleCollapse = useCallback(
    (eventId: string) => setCollapsedIds((prev) => toggleSet(prev, eventId)),
    [],
  );
  const toggleExpandCollapsed = useCallback(
    (eventId: string) => setExpandedCollapsedIds((prev) => toggleSet(prev, eventId)),
    [],
  );

  /**
   * Set of event ids visible after filtering, or `null` when no filter is active.
   * Matches rows by label substring, then walks the structural parent chain
   * upward to ensure all ancestors of matched nodes remain visible.
   */
  const filteredIds = useMemo(() => {
    const q = filterQuery.trim().toLowerCase();
    if (!q) return null;

    const matched = new Set<string>();
    for (const row of collapsedRows) {
      const label = headerLabel(row.event.header);
      const directMatch = label ? label.toLowerCase().includes(q) : false;
      const customMatch = !directMatch && matchEvent ? matchEvent(row.event, q) : false;
      if (directMatch || customMatch) matched.add(row.event.id);
    }

    const visible = new Set<string>(matched);
    for (const id of matched) {
      let pid = structuralParentMap.get(id);
      while (pid) {
        if (visible.has(pid)) break;
        visible.add(pid);
        pid = structuralParentMap.get(pid);
      }
    }
    return visible;
  }, [filterQuery, collapsedRows, structuralParentMap, matchEvent]);

  const allCollapsed = useMemo(() => {
    if (!isNested) return false;
    const collapsible = collapsedRows.filter((r) => r.hasChildren || r.kind === 'collapsed');
    return collapsible.length > 0 && collapsible.every((r) => collapsedIds.has(r.event.id));
  }, [collapsedRows, collapsedIds, isNested]);

  const toggleCollapseAll = useCallback(() => {
    if (allCollapsed) {
      setCollapsedIds(new Set());
      setExpandedCollapsedIds(new Set());
    } else {
      const allIds = new Set<string>();
      for (const row of collapsedRows) {
        if (row.hasChildren || row.kind === 'collapsed') allIds.add(row.event.id);
      }
      setCollapsedIds(allIds);
    }
  }, [allCollapsed, collapsedRows]);

  /**
   * Final visible row list. Filters `collapsedRows` by:
   * 1. Active filter query (if any)
   * 2. Ancestor collapse state (hides descendants of collapsed parents)
   * 3. Inline-expands repetition groups whose collapsed summary was toggled open
   */
  const rows = useMemo(() => {
    const result: typeof collapsedRows = [];

    for (const row of collapsedRows) {
      if (filteredIds !== null && !filteredIds.has(row.event.id)) continue;

      if (isNested && collapsedIds.size > 0) {
        let hidden = false;
        let pid = structuralParentMap.get(row.event.id);
        while (pid) {
          if (collapsedIds.has(pid)) {
            hidden = true;
            break;
          }
          pid = structuralParentMap.get(pid);
        }
        if (hidden) continue;
      }

      result.push(row);

      if (row.kind === 'collapsed' && expandedCollapsedIds.has(row.event.id)) {
        for (const event of row.events) {
          result.push({ kind: 'normal', event, depth: row.depth + 1, hasChildren: false });
        }
      }
    }

    return result;
  }, [
    collapsedRows,
    collapsedIds,
    expandedCollapsedIds,
    isNested,
    structuralParentMap,
    filteredIds,
  ]);

  /** Hierarchy guides aligned 1:1 with `rows` (empty arrays for roots / flat). */
  const treeGuides = useMemo(() => computeTreeGuides(rows), [rows]);

  /**
   * Maps each event id to its total descendant count (transitive).
   * Built bottom-up: each event propagates its own subtotal + 1 to its parent.
   * Used to show child-count badges on collapsed rows.
   */
  const totalDescendantsMap = useMemo(() => {
    const totals = new Map<string, number>();
    for (let i = events.length - 1; i >= 0; i--) {
      const e = events[i];
      const selfTotal = totals.get(e.id) ?? 0;
      if (e.parentId && e.parentId !== e.id) {
        totals.set(e.parentId, (totals.get(e.parentId) ?? 0) + 1 + selfTotal);
      }
    }
    return totals;
  }, [events]);

  const { viewport, setViewport, pan, zoomAt } = useWaterfallViewport({
    minStart: tree.minStart,
    maxEnd: tree.maxEnd,
  });

  const panRef = useRef(pan);
  const zoomAtRef = useRef(zoomAt);
  useLayoutEffect(() => {
    panRef.current = pan;
  }, [pan]);
  useLayoutEffect(() => {
    zoomAtRef.current = zoomAt;
  }, [zoomAt]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [rowsScroller, setRowsScroller] = useState<HTMLElement | null>(null);

  // Whether the row box scrolls depends on the container and the row count, so
  // pick the scroll element again whenever the row box or the list resizes.
  useLayoutEffect(() => {
    const rowBox = scrollRef.current;
    const list = listRef.current;
    if (!rowBox || !list) return;
    const update = () => setRowsScroller(rowsScrollElement(rowBox));
    update();
    const observer = new ResizeObserver(update);
    observer.observe(rowBox);
    observer.observe(list);
    return () => observer.disconnect();
  }, [children?.empty]);

  // eslint-disable-next-line react-hooks/incompatible-library
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => rowsScroller,
    estimateSize: () => rowHeight,
    overscan: 20,
    // Measure the offset from the list's position rather than `scrollTop`, so
    // the same reading works for the row box and for a scrolling ancestor with
    // other content above the waterfall.
    observeElementOffset: (instance, onOffset) => {
      const scroller = instance.scrollElement;
      const list = listRef.current;
      if (!scroller || !list) return;
      onOffset(rowsScrollOffset(scroller, list), false);
      return observeElementOffset(instance, (_scrollTop, isScrolling) => {
        onOffset(rowsScrollOffset(scroller, list), isScrolling);
      });
    },
  });

  const virtualRows = virtualizer.getVirtualItems();
  const totalSize = virtualizer.getTotalSize();

  const { width: chartWidth, ref: chartContainerRef } = useDimensions<HTMLDivElement>();

  const [hoveredId, setHoveredId] = useState<string | null>(null);

  const [hoverX, setHoverX] = useState<number | null>(null);
  const chartAreaRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const area = chartAreaRef.current;
    if (!area) return;
    const onMove = (e: MouseEvent) => {
      const el = chartContainerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      setHoverX(e.clientX - rect.left);
    };
    const onLeave = () => setHoverX(null);
    area.addEventListener('mousemove', onMove);
    area.addEventListener('mouseleave', onLeave);
    return () => {
      area.removeEventListener('mousemove', onMove);
      area.removeEventListener('mouseleave', onLeave);
    };
  }, [chartContainerRef]);

  const viewportRef = useRef(viewport);
  useLayoutEffect(() => {
    viewportRef.current = viewport;
  }, [viewport]);

  /**
   * Non-passive wheel handler: intercepts horizontal scroll gestures
   * (trackpad swipe) and converts them to viewport panning. Uses refs
   * to avoid re-attaching the listener on every state change.
   */
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const handler = (e: WheelEvent) => {
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const vp = viewportRef.current;
        const span = vp.viewEnd - vp.viewStart;
        const dt = (e.deltaX / (el.clientWidth || 1)) * span;
        panRef.current(dt);
      }
    };
    el.addEventListener('wheel', handler, { passive: false });
    return () => el.removeEventListener('wheel', handler);
  }, []);

  if (children?.empty) {
    return <Box minHeight="16">{children.empty}</Box>;
  }

  return (
    // `h:100%` fills a definite-height container (a fixed grid cell); `minH`
    // gives it an intrinsic floor in an auto-height container (stack/column),
    // where `h:100%` resolves to `auto` and would otherwise collapse to 0.
    <Box
      display="flex"
      flexDir="column"
      h="100%"
      // TODO: content-height by design (long traces grow; drawer bodies
      // scroll it) — if contained waterfalls are ever wanted, swap this
      // collapse guard for `fillHeight` plus an inner scroll region.
      minH="320px"
      w="100%"
      bg="bg"
      color="fg"
      overflow="hidden"
    >
      {/* Minimap */}
      <Flex w="100%" flexShrink={0}>
        <Box w={`${headerWidth}px`} flexShrink={0} />
        <Box flex={1} minW={0}>
          <WaterfallMinimap
            rows={collapsedRows}
            minStart={tree.minStart}
            maxEnd={tree.maxEnd}
            colors={colors}
            viewport={viewport}
            onViewportChange={setViewport}
            onZoom={zoomAt}
            height={MINIMAP_HEIGHT}
          />
        </Box>
      </Flex>

      {/* Header row */}
      <Flex w="100%" flexShrink={0} position="sticky" top={0} zIndex={2} bg="bg">
        <Flex
          w={`${headerWidth}px`}
          minW={`${headerWidth}px`}
          maxW={`${headerWidth}px`}
          px="xs"
          align="center"
          position="relative"
          flexShrink={0}
        >
          <HStack gap="xs" w="100%">
            <Input
              size="xs"
              type="search"
              placeholder="Filter…"
              value={filterQuery}
              onChange={(e) => setFilterQuery(e.target.value)}
              borderRadius="sm"
              fontSize="xs"
            />
            {isNested && (
              <IconButton
                aria-label={allCollapsed ? 'Expand all' : 'Collapse all'}
                title={allCollapsed ? 'Expand all' : 'Collapse all'}
                size="xs"
                variant="ghost"
                onClick={toggleCollapseAll}
              >
                {allCollapsed ? '⊞' : '⊟'}
              </IconButton>
            )}
          </HStack>
          <Box
            onMouseDown={handleMouseDownResizer}
            position="absolute"
            top={0}
            right="-2px"
            bottom={0}
            w="4px"
            cursor="col-resize"
            zIndex={10}
          />
        </Flex>
        <Box ref={chartContainerRef} flex={1} minW={0} p="none">
          <WaterfallAxis
            viewStart={viewport.viewStart}
            viewEnd={viewport.viewEnd}
            minStart={tree.minStart}
            width={chartWidth}
            hoverX={hoverX}
          />
        </Box>
      </Flex>

      {/* Virtualized rows */}
      <Box ref={chartAreaRef} flex={1} minH={0} display="flex" flexDir="column">
        {/* Limit contained waterfalls to whole rows. */}
        <Box
          ref={scrollRef}
          flex="0 1 auto"
          overflow="auto"
          minH={0}
          maxH={wholeRowsHeight('100%', stepsLength(rowHeight / STEP_PX))}
        >
          <Box ref={listRef} position="relative" h={`${totalSize}px`} w="100%">
            {virtualRows.map((vr) => {
              const row = rows[vr.index];
              if (!row) return null;
              return (
                <Box
                  key={vr.index}
                  position="absolute"
                  top={0}
                  left={0}
                  w="100%"
                  transform={`translateY(${vr.start}px)`}
                >
                  <WaterfallTableRow
                    row={row}
                    viewStart={viewport.viewStart}
                    viewEnd={viewport.viewEnd}
                    chartWidth={chartWidth}
                    headerWidth={headerWidth}
                    rowHeight={rowHeight}
                    isTwoLine={isTwoLine}
                    colors={colors}
                    isNested={isNested}
                    isOdd={vr.index % 2 === 1}
                    treeGuides={treeGuides[vr.index]}
                    hoverX={hoverX}
                    hoveredId={hoveredId}
                    onHover={setHoveredId}
                    onHeaderClick={onHeaderClick}
                    onBarClick={onBarClick}
                    rowAriaHasPopup={rowAriaHasPopup}
                    isDetailOpen={expandedId === row.event.id}
                    onToggleCollapse={toggleCollapse}
                    onToggleExpandCollapsed={toggleExpandCollapsed}
                    isCollapsed={collapsedIds.has(row.event.id)}
                    isExpandedCollapsed={expandedCollapsedIds.has(row.event.id)}
                    totalCount={
                      row.kind === 'collapsed'
                        ? row.events.length
                        : (totalDescendantsMap.get(row.event.id) ?? 0)
                    }
                  />
                </Box>
              );
            })}
          </Box>
        </Box>
      </Box>
      {/* Key for what the bars are coloured by. */}
      <Box flexShrink={0}>
        <LegendStrip entries={colors.legend} />
      </Box>
      {/* Span-scoped triggerable surface (e.g. a drawer); it portals itself. */}
      <div hidden>{children?.detail}</div>
    </Box>
  );
};
