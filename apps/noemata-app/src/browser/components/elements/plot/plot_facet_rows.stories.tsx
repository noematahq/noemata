import type { ReactElement } from 'react';
import { preview } from '@noemata/stories/.storybook/preview.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { TIME_BUCKET } from '@noemata/frames/shared/db/frame_runtime.ts';
import { Table } from '@noemata/table/table.ts';
import { ElementStory } from '../testing/element_story.tsx';

/**
 * `@block/plot` stories for a path stacked into `fy` rows: one small multiple
 * per facet value over a shared x axis, each row labelled by its facet value
 * with the y axis hidden. Each story is wrapped in `@block/crosshair` so the
 * hover readout — which offsets every series by its row — can be checked.
 */
const meta = preview.meta({
  title: '@element/plot/facet rows',
  component: ElementStory,
  parameters: { layout: 'padded' },
});

const NOW = new Date('2024-01-15T14:00:00Z').getTime();
const MINUTE = 60_000;
const TICKS = 120;

interface SeriesShape {
  base: number;
  amplitude: number;
  /** Bucket index at which the series steps up, for change detection. */
  stepAt?: number;
  stepBy?: number;
}

const SERVICES: Record<string, SeriesShape> = {
  frontend: { base: 400, amplitude: 60 },
  cart: { base: 120, amplitude: 25, stepAt: 70, stepBy: 90 },
  checkout: { base: 80, amplitude: 15 },
  payment: { base: 40, amplitude: 8, stepAt: 45, stepBy: 30 },
  shipping: { base: 25, amplitude: 6 },
  email: { base: 10, amplitude: 3 },
};

/** Deterministic pseudo-noise so the stories render the same on every load. */
function noise(seed: number): number {
  const x = Math.sin(seed * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}

/**
 * Per-minute request counts for a handful of services, stamped with the time
 * context a minute-bucketed query result carries so the reducer densifies and
 * lays the buckets out on the shared window.
 */
function requestsByService(services: Record<string, SeriesShape> = SERVICES): Table {
  const rows = Object.entries(services).flatMap(([service, shape], s) =>
    Array.from({ length: TICKS }, (_, i) => {
      const step = shape.stepAt !== undefined && i >= shape.stepAt ? (shape.stepBy ?? 0) : 0;
      const wave = Math.sin(i / 20 + s) * shape.amplitude * 0.5;
      const jitter = (noise(i * 31 + s * 7) - 0.5) * shape.amplitude * 0.3;
      return {
        [TIME_BUCKET]: new Date(NOW + i * MINUTE),
        service,
        requests: Math.max(0, Math.round(shape.base + wave + jitter + step)),
        errors: Math.max(0, Math.round((shape.base + step) * 0.04 + jitter * 0.1)),
      };
    }),
  );
  const window = { start: NOW, end: NOW + TICKS * MINUTE };
  return Table.fromDocuments(rows).withTimeContext({
    window,
    effective: window,
    shiftMs: 0,
    timezone: 'UTC',
    buckets: { column: TIME_BUCKET, interval: { value: 1, unit: 'minutes' } },
  });
}

const REQUESTS = requestsByService();

const DEPLOY = new Date(NOW + 58 * MINUTE);
const INCIDENT_START = new Date(NOW + 72 * MINUTE);
const INCIDENT_END = new Date(NOW + 95 * MINUTE);

/** Wrap a `@block/plot` in a crosshair scope inside the story harness. */
function plot(block: Block): ReactElement {
  return <ElementStory block={{ '@block/crosshair': { block } }} />;
}

/** One line per service, rows sharing the container's height. */
export const LineRows = meta.story({
  name: 'Lines stacked by fy',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': REQUESTS },
          y: 'requests',
          fy: 'service',
          scales: { fy: { label: 'Service' } },
        },
      },
    }),
});

/** A fixed height per row: the chart sizes itself from the row count. */
export const LineRowsFixedHeight = meta.story({
  name: 'Lines stacked by fy, 48px rows',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': REQUESTS },
          y: 'requests',
          fy: 'service',
          scales: { fy: { row_height: '12r' } },
        },
      },
    }),
});

/** Two measures per row, coloured by column, so each row is a small multi-series chart. */
export const AreaRowsBySeries = meta.story({
  name: 'Areas stacked by fy, two series per row',
  render: () =>
    plot({
      '@block/plot': {
        area_y: {
          from: { '@expr/data_table': REQUESTS },
          y: ['requests', 'errors'],
          fy: 'service',
          fill_opacity: 0.5,
          scales: { fy: { row_height: '14r' } },
        },
      },
    }),
});

/**
 * Annotations on a stacked chart. The deploy and the incident window carry no
 * facet channel, so they span every row; the change markers come from
 * `changes: true`, which binds the mark's `fy`, so each lands in its own row.
 */
export const RowsWithAnnotations = meta.story({
  name: 'Rows with annotations and per-row changes',
  render: () =>
    plot({
      '@block/plot': {
        line_y: {
          from: { '@expr/data_table': REQUESTS },
          y: 'requests',
          fy: 'service',
          changes: true,
          scales: { fy: { row_height: '14r' } },
          annotations: [
            {
              point: {
                from: { '@expr/data_table': [{ at: DEPLOY, version: 'v2.14.1' }] },
                x: 'at',
                line: { literal: 'dashed' },
                color: { severity: { literal: 'info' } },
                label: 'version',
              },
            },
            {
              range: {
                from: { '@expr/data_table': [{ fired: INCIDENT_START, recovered: INCIDENT_END }] },
                x1: 'fired',
                x2: 'recovered',
                color: { severity: { literal: 'critical' } },
                label: { literal: 'Elevated errors' },
              },
            },
          ],
        },
      },
    }),
});

/** Vertical bars over time stacked the same way: one row of bars per service. */
export const BarRows = meta.story({
  name: 'Bars over time stacked by fy',
  render: () =>
    plot({
      '@block/plot': {
        bar_y: {
          from: { '@expr/data_table': REQUESTS },
          y: 'errors',
          fy: 'service',
          scales: { fy: { row_height: '12r' } },
        },
      },
    }),
});

/** A `multi` whose layers each facet on the same column. */
export const MultiRows = meta.story({
  name: 'Multi layers stacked by fy',
  render: () =>
    plot({
      '@block/plot': {
        multi: {
          from: { '@expr/data_table': REQUESTS },
          scales: { fy: { row_height: '12r' } },
          marks: [
            { area_y: { y: 'requests', fy: 'service', label: 'requests', fill_opacity: 0.25 } },
            { line_y: { y: 'errors', fy: 'service', label: 'errors' } },
          ],
        },
      },
    }),
});
