import { describe, expect, test } from 'vitest';
import {
  cellPosition,
  latticeFor,
  layoutWaffle,
  meshSteps,
  type WaffleLayout,
  type WaffleLayoutInput,
  type WaffleLayoutSectionInput,
  type WaffleSectionLayout,
} from './waffle_layout.ts';

const BASE: Omit<WaffleLayoutInput, 'sections' | 'shape'> = {
  width: 800,
  height: 600,
  gap: 2,
  minCell: 10,
  maxCell: 56,
  headerHeight: 20,
  sectionGapX: 16,
  sectionGapY: 12,
};

function layout(
  sections: WaffleLayoutSectionInput[],
  shape: WaffleLayoutInput['shape'],
  overrides: Partial<WaffleLayoutInput> = {},
): WaffleLayout {
  return layoutWaffle({ ...BASE, sections, shape, ...overrides });
}

/** Axis-aligned disjointness of two section boxes. */
function disjoint(a: WaffleSectionLayout, b: WaffleSectionLayout): boolean {
  return (
    a.x + a.width <= b.x || b.x + b.width <= a.x || a.y + a.height <= b.y || b.y + b.height <= a.y
  );
}

/** Every placed cell's centre, in container coordinates. */
function cellCenters(
  result: WaffleLayout,
  input: { headerHeight: number; gap: number },
  shape: 'square' | 'hex',
) {
  const lattice = latticeFor(shape);
  return result.sections.flatMap((section) =>
    Array.from({ length: section.shown }, (_, i) => {
      const pos = cellPosition(i, section.columns, lattice, result.cellWidth, input.gap);
      return {
        section: section.name,
        x: section.x + pos.x + result.cellWidth / 2,
        y: section.y + input.headerHeight + pos.y + result.cellHeight / 2,
      };
    }),
  );
}

describe.each(['square', 'hex'] as const)('layoutWaffle (%s)', (shape) => {
  test('is deterministic', () => {
    const sections = [
      { name: 'a', cells: 40 },
      { name: 'b', cells: 12 },
      { name: 'c', cells: 3 },
    ];
    expect(layout(sections, shape)).toEqual(layout(sections, shape));
  });

  test('conserves cells: shown + overflow equals input', () => {
    const sections = [
      { name: 'a', cells: 900 },
      { name: 'b', cells: 250 },
      { name: 'c', cells: 40 },
    ];
    const result = layout(sections, shape, { width: 400, height: 220 });
    const overflow = result.sections.reduce(
      (sum, section, i) => sum + (sections[i].cells - section.shown),
      0,
    );
    expect(result.totalShown + overflow).toBe(900 + 250 + 40);
  });

  test('roomy container maxes the cell size', () => {
    const result = layout([{ name: null, cells: 10 }], shape, { headerHeight: 0 });
    expect(result.cellWidth).toBe(BASE.maxCell);
    expect(result.sections[0].shown).toBe(10);
  });

  test('zero or negative dimensions yield an empty layout', () => {
    expect(layout([{ name: 'a', cells: 5 }], shape, { width: 0 })).toEqual({
      cellWidth: 0,
      cellHeight: 0,
      sections: [],
      totalShown: 0,
    });
    expect(layout([], shape)).toEqual({
      cellWidth: 0,
      cellHeight: 0,
      sections: [],
      totalShown: 0,
    });
  });

  test('tight container caps rows and reserves a chip slot', () => {
    const sections = [{ name: 'a', cells: 5000 }];
    const result = layout(sections, shape, { width: 300, height: 120 });
    const [section] = result.sections;
    expect(result.cellWidth).toBe(BASE.minCell);
    expect(section.shown).toBeLessThan(5000);
    // The chip occupies the slot after the last shown cell.
    expect(section.shown).toBeLessThanOrEqual(
      section.columns * Math.ceil(5000 / section.columns) - 1,
    );
  });

  test('cells never collide and stay inside their section box', () => {
    const input = { ...BASE, headerHeight: 20, gap: 2 };
    const sections = [
      { name: 'a', cells: 60 },
      { name: 'b', cells: 17 },
      { name: 'c', cells: 5 },
    ];
    const result = layout(sections, shape);
    const centers = cellCenters(result, input, shape);
    const pitch = result.cellWidth + input.gap;
    for (let i = 0; i < centers.length; i += 1) {
      for (let j = i + 1; j < centers.length; j += 1) {
        if (centers[i].section !== centers[j].section) {
          continue;
        }
        const distance = Math.hypot(centers[i].x - centers[j].x, centers[i].y - centers[j].y);
        expect(distance).toBeGreaterThanOrEqual(pitch - 1e-6);
      }
    }
    for (const section of result.sections) {
      expect(section.x + section.width).toBeLessThanOrEqual(BASE.width + 1e-6);
      expect(section.y + section.height).toBeLessThanOrEqual(BASE.height + 1e-6);
    }
  });

  test('sections snap to the background mesh', () => {
    const result = layout(
      [
        { name: 'a', cells: 40 },
        { name: 'b', cells: 11 },
        { name: 'c', cells: 3 },
      ],
      shape,
    );
    const { stepX, stepY } = meshSteps(latticeFor(shape), result.cellWidth, BASE.gap);
    for (const section of result.sections) {
      expect(section.x % stepX).toBeCloseTo(0);
      // The cell area (below the header band) sits on an even mesh row.
      expect((section.y + BASE.headerHeight) % stepY).toBeCloseTo(0);
    }
  });

  test('sections form multi-row clusters, not full-width bands', () => {
    const result = layout([{ name: 'a', cells: 40 }], shape, { width: 1200, height: 800 });
    const [section] = result.sections;
    expect(section.columns).toBeLessThan(20);
    expect(Math.ceil(40 / section.columns)).toBeGreaterThanOrEqual(4);
  });

  test('section boxes never overlap', () => {
    const result = layout(
      [
        { name: 'a', cells: 30 },
        { name: 'b', cells: 30 },
        { name: 'c', cells: 30 },
        { name: 'd', cells: 4 },
      ],
      shape,
      { width: 500, height: 400 },
    );
    const boxes = result.sections;
    for (let i = 0; i < boxes.length; i += 1) {
      for (let j = i + 1; j < boxes.length; j += 1) {
        expect(disjoint(boxes[i], boxes[j])).toBe(true);
      }
    }
  });
});

describe('lattices', () => {
  test('square is the zero-offset unit lattice', () => {
    expect(latticeFor('square')).toEqual({ rowOffset: 0, rowPitch: 1, cellAspect: 1 });
  });

  test('hex offsets odd rows by half a slot and interlocks rows', () => {
    const lattice = latticeFor('hex');
    const pitch = 20 + 2;
    const even = cellPosition(0, 4, lattice, 20, 2);
    const odd = cellPosition(4, 4, lattice, 20, 2);
    expect(even).toEqual({ x: 0, y: 0 });
    expect(odd.x).toBeCloseTo(pitch / 2);
    expect(odd.y).toBeCloseTo((Math.sqrt(3) / 2) * pitch);
    expect(lattice.cellAspect).toBeCloseTo(2 / Math.sqrt(3));
  });
});

test('a short square strip keeps one row of cells under the header band', () => {
  // Three two-cell groups in 64 px: the header band is shorter than a mesh
  // row, and on the square lattice the cells start on the row right below it
  // instead of skipping to the next even row and shrinking to fit three rows.
  const result = layout(
    [
      { name: 'a', cells: 2 },
      { name: 'b', cells: 2 },
      { name: 'c', cells: 2 },
    ],
    'square',
    { width: 400, height: 64 },
  );
  const { stepY } = meshSteps(latticeFor('square'), result.cellWidth, BASE.gap);
  expect(result.cellWidth).toBeGreaterThanOrEqual(24);
  for (const section of result.sections) {
    expect(section.shown).toBe(2);
    expect(section.columns).toBe(2);
    expect(section.y + BASE.headerHeight).toBeLessThan(2 * stepY);
  }
});
