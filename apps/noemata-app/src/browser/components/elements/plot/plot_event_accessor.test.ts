import { describe, expect, it } from 'vitest';
import { Table } from '@noemata/table/table.ts';
import type { MarkWithDataTable } from '@noemata/frames/shared/blocks/nodes/blocks/plot/mark_with_data_table.ts';
import { extractPlotEvents } from './plot_event_accessor.ts';

/**
 * Unit tests for {@link extractPlotEvents}. A mark contributes events when
 * its channels bind an x-column and nothing on y (a rule at an instant, a
 * rect between two instants). Anything else — a series line, a threshold
 * ruleY, a breach rect, a marker dot — is ignored.
 */

function markOf(mark: object, table: Table): MarkWithDataTable {
  return { mark, table } as MarkWithDataTable;
}

describe('extractPlotEvents', () => {
  it('picks a ruleX with x-only bound as a point event', () => {
    const deploys = Table.fromDocuments([
      { at: 100, ver: 'v1.0', notes: 'first' },
      { at: 200, ver: 'v1.1', notes: 'second' },
    ]);
    const events = extractPlotEvents([
      markOf(
        {
          ruleX: {
            x: 'at',
            stroke: { literal: '#0af' },
            tooltip: { label: 'ver', detail: 'notes' },
          },
        },
        deploys,
      ),
    ]);
    expect(events).toEqual([
      { kind: 'point', x: 100, label: 'v1.0', detail: 'first', color: '#0af' },
      { kind: 'point', x: 200, label: 'v1.1', detail: 'second', color: '#0af' },
    ]);
  });

  it('picks a rect with x1/x2 columns as a range event', () => {
    const incidents = Table.fromDocuments([
      { started: 500, ended: 800, name: 'p95 spike', team: 'search' },
    ]);
    const events = extractPlotEvents([
      markOf(
        {
          rect: {
            x1: 'started',
            x2: 'ended',
            fill: { literal: '#dc2626' },
            fill_opacity: 0.1,
            tooltip: { label: 'name', detail: 'team' },
          },
        },
        incidents,
      ),
    ]);
    expect(events).toEqual([
      {
        kind: 'range',
        x1: 500,
        x2: 800,
        label: 'p95 spike',
        detail: 'search',
        color: '#dc2626',
      },
    ]);
  });

  it('skips a ruleY (has no x)', () => {
    const events = extractPlotEvents([markOf({ ruleY: { y: 500 } }, Table.fromDocuments([{}]))]);
    expect(events).toEqual([]);
  });

  it('skips a rect with numeric y edges (a threshold breach fill)', () => {
    const events = extractPlotEvents([
      markOf({ rect: { y1: 500, y2: 500, fill: { literal: 'red' } } }, Table.fromDocuments([{}])),
    ]);
    expect(events).toEqual([]);
  });

  it('skips a ruleX that also binds y (a value series treated as a rule)', () => {
    const events = extractPlotEvents([
      markOf({ ruleX: { x: 'ts', y: 'value' } }, Table.fromDocuments([{ ts: 1, value: 5 }])),
    ]);
    expect(events).toEqual([]);
  });

  it('emits point events without label/detail when the tooltip bag is absent', () => {
    const deploys = Table.fromDocuments([{ at: 300 }]);
    const events = extractPlotEvents([
      markOf({ ruleX: { x: 'at', stroke: { literal: '#000' } } }, deploys),
    ]);
    expect(events).toEqual([{ kind: 'point', x: 300, color: '#000' }]);
  });
});
