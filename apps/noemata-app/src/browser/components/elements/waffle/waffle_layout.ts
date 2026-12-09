import type { WaffleShape } from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';

/**
 * Geometry of the cell lattice, derived from the shape. Squares are the
 * degenerate case of the hex packing: no odd-row offset, unit row pitch,
 * square cell box.
 */
export interface WaffleLattice {
  /** Fraction of the slot pitch that odd rows shift right. */
  rowOffset: number;
  /** Vertical distance between row centres as a fraction of the slot pitch. */
  rowPitch: number;
  /** Cell box height over width. */
  cellAspect: number;
}

const SQUARE_LATTICE: WaffleLattice = { rowOffset: 0, rowPitch: 1, cellAspect: 1 };
/** Pointy-top hexes: odd rows shift half a slot, rows interlock at √3/2 pitch. */
const HEX_LATTICE: WaffleLattice = {
  rowOffset: 0.5,
  rowPitch: Math.sqrt(3) / 2,
  cellAspect: 2 / Math.sqrt(3),
};

export function latticeFor(shape: WaffleShape): WaffleLattice {
  return shape === 'hex' ? HEX_LATTICE : SQUARE_LATTICE;
}

export interface WaffleLayoutSectionInput {
  name: string | null;
  /** Cells to place in this section. */
  cells: number;
}

export interface WaffleLayoutInput {
  width: number;
  height: number;
  /** Sections in render order (the reducer already sorted them). */
  sections: WaffleLayoutSectionInput[];
  shape: WaffleShape;
  /** Gap between cell boxes, px. */
  gap: number;
  /** Cell box width bounds, px. */
  minCell: number;
  maxCell: number;
  /** Header band above each section's cells; 0 renders no headers. */
  headerHeight: number;
  /** Gap between packed section boxes. */
  sectionGapX: number;
  sectionGapY: number;
}

export interface WaffleSectionLayout {
  name: string | null;
  /** Box position and size, including the header band. */
  x: number;
  y: number;
  width: number;
  height: number;
  columns: number;
  /**
   * Cells actually placed. When fewer than the section's input, the next slot
   * (index `shown`) is reserved for a "+N more" chip.
   */
  shown: number;
}

export interface WaffleLayout {
  cellWidth: number;
  cellHeight: number;
  sections: WaffleSectionLayout[];
  totalShown: number;
}

const EMPTY_LAYOUT: WaffleLayout = { cellWidth: 0, cellHeight: 0, sections: [], totalShown: 0 };

/**
 * Width bias of a section's cluster: columns ≈ √cells × bias, so groups read
 * as roughly-square, slightly-wide blobs (the host-map look) rather than
 * full-width bands.
 */
const CLUSTER_WIDTH_BIAS = 1.25;

function clusterColumns(cells: number, maxColumns: number): number {
  return Math.max(
    1,
    Math.min(maxColumns, Math.min(cells, Math.ceil(Math.sqrt(cells) * CLUSTER_WIDTH_BIAS))),
  );
}

/**
 * Mesh steps of the lattice at a cell size: sections snap to these so their
 * cells land exactly on the container-filling background mesh. On a lattice
 * with offset rows (hex) `stepY` spans two rows, because a section's row 0
 * must align with an even (unoffset) mesh row; on the square lattice every
 * mesh row is alike, so a section may start on any of them and a header band
 * shorter than a row no longer pushes the cells down a whole extra row.
 */
export function meshSteps(
  lattice: WaffleLattice,
  cellWidth: number,
  gap: number,
): { stepX: number; stepY: number } {
  const pitch = cellWidth + gap;
  const rowsPerStep = lattice.rowOffset === 0 ? 1 : 2;
  return { stepX: pitch, stepY: rowsPerStep * lattice.rowPitch * pitch };
}

function quantizeUp(value: number, step: number): number {
  return step <= 0 ? value : Math.ceil(value / step - 1e-9) * step;
}

/** Top-left of the lattice slot at (col, row) — the one placement primitive. */
function slotPosition(
  col: number,
  row: number,
  lattice: WaffleLattice,
  cellWidth: number,
  gap: number,
): { x: number; y: number } {
  const pitch = cellWidth + gap;
  return {
    x: col * pitch + (row % 2 === 1 ? lattice.rowOffset * pitch : 0),
    y: row * lattice.rowPitch * pitch,
  };
}

/** Position of a slot within its section's cell area (below the header). */
export function cellPosition(
  index: number,
  columns: number,
  lattice: WaffleLattice,
  cellWidth: number,
  gap: number,
): { x: number; y: number } {
  return slotPosition(index % columns, Math.floor(index / columns), lattice, cellWidth, gap);
}

interface SectionBox {
  columns: number;
  rows: number;
  width: number;
  height: number;
}

/** Section box dimensions for a candidate cell size, before packing. */
function sectionBox(
  columns: number,
  rows: number,
  cellWidth: number,
  lattice: WaffleLattice,
  gap: number,
  headerHeight: number,
): SectionBox {
  const pitch = cellWidth + gap;
  const cellHeight = cellWidth * lattice.cellAspect;
  const offset = rows > 1 ? lattice.rowOffset * pitch : 0;
  return {
    columns,
    rows,
    width: columns * cellWidth + (columns - 1) * gap + offset,
    height: headerHeight + cellHeight + (rows - 1) * lattice.rowPitch * pitch,
  };
}

/**
 * Greedy first-fit shelf packing, quantized to the mesh: every section's x
 * snaps to a column pitch and its cell area (below the header) to an even mesh
 * row, so cells land exactly on the background lattice. Deterministic for a
 * fixed input order.
 */
function packShelves(
  boxes: SectionBox[],
  containerWidth: number,
  sectionGapX: number,
  sectionGapY: number,
  steps: { stepX: number; stepY: number },
  headerHeight: number,
): { positions: { x: number; y: number }[]; totalHeight: number } {
  const snapY = (rawY: number): number =>
    quantizeUp(rawY + headerHeight, steps.stepY) - headerHeight;
  const positions: { x: number; y: number }[] = [];
  let shelfY = snapY(0);
  let shelfHeight = 0;
  let cursorX = 0;
  for (const box of boxes) {
    let x = cursorX === 0 ? 0 : quantizeUp(cursorX + sectionGapX, steps.stepX);
    if (cursorX > 0 && x + box.width > containerWidth) {
      shelfY = snapY(shelfY + shelfHeight + sectionGapY);
      shelfHeight = 0;
      x = 0;
    }
    positions.push({ x, y: shelfY });
    cursorX = x + box.width;
    shelfHeight = Math.max(shelfHeight, box.height);
  }
  return { positions, totalHeight: boxes.length === 0 ? 0 : shelfY + shelfHeight };
}

/** Max columns that fit the container width at a cell size, offset row included. */
function maxColumnsFor(
  containerWidth: number,
  cellWidth: number,
  lattice: WaffleLattice,
  gap: number,
): number {
  const pitch = cellWidth + gap;
  const usable = containerWidth - lattice.rowOffset * pitch;
  return Math.max(1, Math.floor((usable + gap) / pitch));
}

/**
 * Build the boxes for a candidate cell size, rows uncapped (every cell gets a
 * slot). Sections shape into squarish, slightly-wide clusters.
 */
function boxesFor(
  sections: WaffleLayoutSectionInput[],
  cellWidth: number,
  input: WaffleLayoutInput,
  lattice: WaffleLattice,
): SectionBox[] {
  const maxColumns = maxColumnsFor(input.width, cellWidth, lattice, input.gap);
  return sections.map((section) => {
    const columns = clusterColumns(section.cells, maxColumns);
    const rows = Math.max(1, Math.ceil(section.cells / columns));
    return sectionBox(columns, rows, cellWidth, lattice, input.gap, input.headerHeight);
  });
}

function packedHeight(
  boxes: SectionBox[],
  input: WaffleLayoutInput,
  lattice: WaffleLattice,
  cellWidth: number,
): number {
  return packShelves(
    boxes,
    input.width,
    input.sectionGapX,
    input.sectionGapY,
    meshSteps(lattice, cellWidth, input.gap),
    input.headerHeight,
  ).totalHeight;
}

/**
 * Lay the waffle out inside a measured container: pick the largest cell size in
 * `[minCell, maxCell]` whose sections shelf-pack into the height, and when even
 * the minimum doesn't fit, cap rows section-by-section (tallest first) and
 * reserve the last visible slot of each capped section for a "+N more" chip.
 * Deterministic for a fixed input.
 */
export function layoutWaffle(input: WaffleLayoutInput): WaffleLayout {
  const sections = input.sections.filter((section) => section.cells > 0);
  if (sections.length === 0 || input.width <= 0 || input.height <= 0) {
    return EMPTY_LAYOUT;
  }
  const lattice = latticeFor(input.shape);

  const fits = (cellWidth: number): boolean =>
    packedHeight(boxesFor(sections, cellWidth, input, lattice), input, lattice, cellWidth) <=
    input.height;

  let cellWidth = input.minCell;
  if (fits(input.maxCell)) {
    cellWidth = input.maxCell;
  } else if (fits(input.minCell)) {
    let lo = input.minCell;
    let hi = input.maxCell;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi + 1) / 2);
      if (fits(mid)) {
        lo = mid;
      } else {
        hi = mid - 1;
      }
    }
    cellWidth = lo;
  }

  // Rows per section, capped tallest-first until the packing fits (or every
  // section is down to a single row — a container this short clips instead).
  const boxes = boxesFor(sections, cellWidth, input, lattice);
  while (packedHeight(boxes, input, lattice, cellWidth) > input.height) {
    let tallest = -1;
    for (let i = 0; i < boxes.length; i += 1) {
      if (boxes[i].rows > 1 && (tallest === -1 || boxes[i].rows > boxes[tallest].rows)) {
        tallest = i;
      }
    }
    if (tallest === -1) {
      break;
    }
    const box = boxes[tallest];
    boxes[tallest] = sectionBox(
      box.columns,
      box.rows - 1,
      cellWidth,
      lattice,
      input.gap,
      input.headerHeight,
    );
  }

  const { positions } = packShelves(
    boxes,
    input.width,
    input.sectionGapX,
    input.sectionGapY,
    meshSteps(lattice, cellWidth, input.gap),
    input.headerHeight,
  );
  let totalShown = 0;
  const laidOut: WaffleSectionLayout[] = sections.map((section, i) => {
    const box = boxes[i];
    const capacity = box.columns * box.rows;
    const shown = section.cells <= capacity ? section.cells : capacity - 1;
    totalShown += shown;
    return {
      name: section.name,
      x: positions[i].x,
      y: positions[i].y,
      width: box.width,
      height: box.height,
      columns: box.columns,
      shown,
    };
  });

  return {
    cellWidth,
    cellHeight: Math.round(cellWidth * lattice.cellAspect),
    sections: laidOut,
    totalShown,
  };
}
