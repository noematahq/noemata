import { describe, expect, it } from 'vitest';
import { normalizePlotInput } from './plot_normalize_input.ts';

describe('normalizePlotInput', () => {
  it('lifts a single mark’s scales out, leaving a scaleless mark', () => {
    expect(
      normalizePlotInput({
        line_y: { from: 'spans', y: 'avg(Duration)', scales: { y: { label: 'ms' } } },
      }),
    ).toEqual({
      marks: [{ line_y: { from: 'spans', y: 'avg(Duration)' } }],
      scales: { y: { label: 'ms' } },
    });
  });

  it('lifts the whole-plot options off a single mark — the slim spark-cell shape', () => {
    expect(
      normalizePlotInput({
        bar_y: { compact: true, chrome: false, content_width: '35c', from: 'series', y: 'Events' },
      }),
    ).toEqual({
      marks: [{ bar_y: { from: 'series', y: 'Events' } }],
      scales: undefined,
      compact: true,
      aspectRatio: undefined,
      contentWidth: '35c',
      empty: undefined,
    });
  });

  it('lifts `content_width` off a multi like the other whole-plot options', () => {
    const { contentWidth, marks } = normalizePlotInput({
      multi: { from: 'series', content_width: '35c', marks: [{ line_y: { y: 'p95' } }] },
    });
    expect({ contentWidth, marks }).toEqual({
      contentWidth: '35c',
      marks: [{ line_y: { from: 'series', y: 'p95' } }],
    });
  });

  it('lifts a calendar’s whole-plot options rather than leaking them into the cell', () => {
    const { compact, aspectRatio, contentWidth, marks } = normalizePlotInput({
      calendar: {
        from: 'events',
        x: 'week',
        y: 'dow',
        color: 'count',
        interval: 'week',
        aspect_ratio: 1,
        content_width: '11c',
      },
    });
    expect({ compact, aspectRatio, contentWidth, marks }).toEqual({
      compact: undefined,
      aspectRatio: 1,
      contentWidth: '11c',
      marks: [
        {
          cell: { from: 'events', x: 'week', y: 'dow', color: 'count', inset: 1, border_radius: 2 },
        },
      ],
    });
  });

  it('strips a calendar’s `id` — a node alias, not a channel', () => {
    const base = { from: 'events', x: 'week', y: 'dow', color: 'count', interval: 'week' as const };
    expect(normalizePlotInput({ calendar: { ...base, id: 'contrib' } })).toEqual(
      normalizePlotInput({ calendar: base }),
    );
  });

  it('expands a calendar to a rounded cell (the GitHub-style corners a plain cell lacks)', () => {
    expect(
      normalizePlotInput({
        calendar: { from: 'events', x: 'week', y: 'dow', color: 'count', interval: 'week' },
      }),
    ).toEqual({
      marks: [
        {
          cell: { from: 'events', x: 'week', y: 'dow', color: 'count', inset: 1, border_radius: 2 },
        },
      ],
      scales: {
        x: { gap: 0, axis: false },
        y: { gap: 0, format: { day: 'narrow' } },
        color: { type: { quantile: { n: 5 } }, scheme: 'blues' },
      },
    });
  });

  it('strips a multi’s `id` / panel props — whole-plot fields, not part of the shared data block', () => {
    const base = { from: 'spans', marks: [{ line_y: { y: 'avg(Duration)' } }] };
    expect(normalizePlotInput({ multi: { ...base, id: 'latency', title: 'Latency' } })).toEqual(
      normalizePlotInput({ multi: base }),
    );
  });

  it('merges a multi’s shared data block into each mark, the mark’s own field winning', () => {
    expect(
      normalizePlotInput({
        multi: {
          from: 'spans',
          where: 'ServiceName = {svc:String}',
          marks: [
            { line_y: { y: 'avg(Duration)' } },
            { bar_y: { from: 'other', y: 'count()', x: 'StatusCode' } },
          ],
        },
      }),
    ).toEqual({
      scales: undefined,
      marks: [
        { line_y: { from: 'spans', where: 'ServiceName = {svc:String}', y: 'avg(Duration)' } },
        {
          bar_y: {
            from: 'other',
            where: 'ServiceName = {svc:String}',
            y: 'count()',
            x: 'StatusCode',
          },
        },
      ],
    });
  });
});
