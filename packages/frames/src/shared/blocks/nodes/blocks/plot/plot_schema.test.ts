import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../../document/page_document_kind.ts';
import { FrameValidationError } from '../../../../store/frame_store_errors.ts';
import { validatePageDefinition } from '../../../../store/validate_page_definition.ts';
import { MergedDocument } from '../../../../document/merged_document.ts';

/**
 * Schema validation for `@block/plot`, covering the shapes seen across the
 * real `@block/plot` dashboards (single mark, `multi`, 1-D heatmap, bar with a
 * shared-axis scale) plus the key rejections. Every current `@block/plot` usage
 * translates to a `@block/plot` that passes these same rules.
 */

/** Every issue as `<key the pointer blames> :: <message>`, relative to the plot input. */
function issueDetailsFor(plot: unknown): string[] {
  const page = { title: 'T', page: { '@block/grid': { items: [{ '@block/plot': plot }] } } };
  const doc = MergedDocument.fromText(pageDocumentKind, JSON.stringify(page), {
    path: '@frames/t.page.json',
    cached: testInterning.cached,
  });
  try {
    validatePageDefinition(doc, 'page');
    return [];
  } catch (error) {
    if (FrameValidationError.is(error)) {
      const prefix = '/page/@block~1grid/items/0/@block~1plot';
      return error.issues.map(
        (i) => `${(i.pointer ?? '').replace(prefix, '') || '/'} :: ${i.message}`,
      );
    }
    throw error;
  }
}

function issuesFor(plot: unknown): string[] {
  return issueDetailsFor(plot).map((detail) => detail.split(' :: ')[1]!);
}

describe('@block/plot schema', () => {
  it('accepts a single-mark timeseries line with scales', () => {
    expect(
      issuesFor({
        line_y: {
          from: {
            '@expr/timeseries_query': { from: 'spans', select: [{ as: { Duration: 'avg(D)' } }] },
          },
          y: 'Duration',
          color: 'ServiceName',
          scales: {
            y: { label: 'ms', zero: true },
            color: { scheme: 'turbo', legend: { position: 'right' } },
          },
        },
      }),
    ).toEqual([]);
  });

  it('accepts a multi plot: scaleless marks + shared scales (bare label)', () => {
    expect(
      issuesFor({
        multi: {
          scales: { y: { label: 'cores' } },
          marks: [
            { area_y: { from: 'm', y: 'Cpu', color: { literal: '#3b82f6' } } },
            { rule_y: { from: 'm', y: 'Limit', color: { literal: '#dc2626' } } },
          ],
        },
      }),
    ).toEqual([]);
  });

  it('accepts whole-plot options (compact / aspect_ratio) on a single mark and on multi', () => {
    expect(issuesFor({ cell: { from: 'm', x: 'X', y: 'Y', color: 'C', aspect_ratio: 1 } })).toEqual(
      [],
    );
    expect(
      issuesFor({ multi: { compact: true, marks: [{ line_y: { from: 'm', y: 'V' } }] } }),
    ).toEqual([]);
  });

  it('rejects whole-plot options on a multi layer (they belong on the plot, not a series)', () => {
    expect(
      issuesFor({ multi: { marks: [{ line_y: { from: 'm', y: 'V', aspect_ratio: 1 } }] } }),
    ).not.toEqual([]);
    expect(
      issuesFor({ multi: { marks: [{ line_y: { from: 'm', y: 'V', compact: true } }] } }),
    ).not.toEqual([]);
  });

  it('accepts a 1-D heatmap (cell with y + color, no x) and a discrete format', () => {
    expect(
      issuesFor({
        cell: {
          from: 'spans',
          y: 'Bucket',
          color: 'Count',
          scales: {
            y: { domain: [1, 3, 10], format: 'duration' },
            color: { scheme: 'turbo', unknown: '#ebedf0' },
          },
        },
      }),
    ).toEqual([]);
  });

  it('accepts a bar with a shared-axis scale carrying only a label', () => {
    expect(
      issuesFor({ bar_y: { from: 't', x: 'Bucket', y: 'Count', scales: { x: { label: 'ms' } } } }),
    ).toEqual([]);
  });

  it('accepts facet channels + facet scales on a bar (grouped bars)', () => {
    expect(
      issuesFor({
        bar_y: {
          from: 't',
          fx: 'Bucket',
          x: 'ServiceName',
          y: 'Count',
          color: 'ServiceName',
          scales: { fx: { label: 'Bucket', gap: 0.2 }, x: { axis: false } },
        },
      }),
    ).toEqual([]);
    expect(issuesFor({ bar_x: { from: 't', fy: 'Region', y: 'ServiceName', x: 'Count' } })).toEqual(
      [],
    );
  });

  it('accepts a horizontal bar’s band axis anchored to its bars', () => {
    expect(
      issuesFor({
        bar_x: { from: 't', x: 'Count', y: 'ServiceName', scales: { y: { axis: 'bars' } } },
      }),
    ).toEqual([]);
    expect(
      issuesFor({
        bar_x: {
          from: 't',
          x: 'Count',
          y: 'S',
          scales: { y: { axis: { bars: 'prefer_inside' } } },
        },
      }),
    ).toEqual([]);
    // …and a `multi`, whose shared `y` may be one.
    expect(
      issuesFor({
        multi: {
          from: 't',
          marks: [{ bar_x: { x: 'Count', y: 'S' } }],
          scales: { y: { axis: 'bars' } },
        },
      }),
    ).toEqual([]);
  });

  it('rejects the bars anchor on every axis that can have no bars to write on', () => {
    // An anchor the schema doesn't know at all.
    expect(
      issuesFor({ bar_x: { from: 't', x: 'Count', y: 'S', scales: { y: { axis: 'inside' } } } }),
    ).not.toEqual([]);
    // A bar's own value axis; a vertical bar's bands (labels are horizontal-only);
    // a mark whose axes are pinned by geometry; a facet band.
    expect(
      issuesFor({ bar_x: { from: 't', x: 'Count', y: 'S', scales: { x: { axis: 'bars' } } } }),
    ).not.toEqual([]);
    expect(
      issuesFor({ bar_y: { from: 't', x: 'S', y: 'Count', scales: { x: { axis: 'bars' } } } }),
    ).not.toEqual([]);
    expect(
      issuesFor({ line_y: { from: 't', y: 'V', scales: { x: { axis: 'bars' } } } }),
    ).not.toEqual([]);
    expect(
      issuesFor({
        cell: { from: 't', x: 'X', y: 'Y', color: 'C', scales: { y: { axis: 'bars' } } },
      }),
    ).not.toEqual([]);
    expect(
      issuesFor({
        bar_y: { from: 't', fx: 'R', x: 'S', y: 'C', scales: { fx: { axis: 'bars' } } },
      }),
    ).not.toEqual([]);
  });

  it('accepts facet channels and facet scales on a path mark', () => {
    expect(
      issuesFor({
        line_y: { from: 't', y: 'V', fy: 'Service', scales: { fy: { row_height: '10r' } } },
      }),
    ).toEqual([]);
    expect(issuesFor({ area_y: { from: 't', y: 'V', fx: 'Region' } })).toEqual([]);
  });

  it('rejects facet channels on marks with no faceted form', () => {
    expect(issuesFor({ dot: { from: 't', x: 'X', y: 'V', fx: 'Region' } })).not.toEqual([]);
    expect(
      issuesFor({ cell: { from: 't', x: 'X', y: 'Y', color: 'C', fy: 'Region' } }),
    ).not.toEqual([]);
  });

  it('rejects a facet scale where the mark cannot facet, and a continuous knob on one', () => {
    expect(
      issuesFor({ dot: { from: 't', x: 'X', y: 'V', scales: { fx: { label: 'Region' } } } }),
    ).not.toEqual([]);
    // A facet band is always a band — no scale `type` to choose.
    expect(
      issuesFor({
        bar_y: { from: 't', fx: 'B', x: 'S', y: 'C', scales: { fx: { type: 'band' } } },
      }),
    ).not.toEqual([]);
  });

  it('accepts a rect with explicit edges on both axes', () => {
    expect(
      issuesFor({
        rect: {
          from: 't',
          x1: 'X1',
          x2: 'X2',
          y1: 'Y1',
          y2: 'Y2',
          color: 'Status',
          opacity: 'Count',
        },
      }),
    ).toEqual([]);
  });

  it('accepts a rect as explicit edges or a single x/y (widened by a scale interval)', () => {
    expect(issuesFor({ rect: { from: 't', x1: 'X1', x2: 'X2', y1: 'Y1', y2: 'Y2' } })).toEqual([]);
    expect(issuesFor({ rect: { from: 't', x: 'x', y: 'y', inset: 0.5 } })).toEqual([]);
  });

  it('accepts border_radius + inset on a rect-family mark (cell)', () => {
    expect(
      issuesFor({ cell: { from: 't', x: 'X', y: 'Y', color: 'C', border_radius: 2, inset: 1 } }),
    ).toEqual([]);
  });

  it('rejects rect-family styling (border_radius / inset) on marks that do not support it', () => {
    expect(issuesFor({ dot: { from: 't', x: 'X', y: 'Y', border_radius: 2 } })).not.toEqual([]);
    expect(issuesFor({ line_y: { from: 't', y: 'V', inset: 1 } })).not.toEqual([]);
  });

  it('rejects a mark without a data source (`from` is required)', () => {
    expect(issuesFor({ line_y: { y: 'Duration' } })).not.toEqual([]);
  });

  it('accepts an all-constant mark without a `from` (threshold rule, reference dot)', () => {
    expect(issuesFor({ rule_y: { y: 100 } })).toEqual([]);
    expect(issuesFor({ rule_x: { x: { literal: 50 } } })).toEqual([]);
    expect(issuesFor({ dot: { x: 1, y: 2 } })).toEqual([]);
    // A constant colour is a constant too — no `from` required.
    expect(
      issuesFor({ rule_y: { y: 100, color: { literal: 'var(--chakra-colors-fg-error)' } } }),
    ).toEqual([]);
  });

  it('accepts a named-palette colour range and rejects an unknown palette name', () => {
    expect(
      issuesFor({
        bar_y: {
          from: 'logs',
          y: 'count()',
          color: 'Severity',
          scales: { color: { range: { palette: 'severity' } } },
        },
      }),
    ).toEqual([]);
    expect(
      issuesFor({
        bar_y: {
          from: 'logs',
          y: 'count()',
          color: 'Severity',
          scales: { color: { range: { palette: 'severty' } } },
        },
      }),
    ).not.toEqual([]);
  });

  it('accepts palette aliases that target an entry of the named palette', () => {
    const withAliases = (aliases: Record<string, string>) =>
      issuesFor({
        bar_y: {
          from: 'alerts',
          y: 'count()',
          color: 'Status',
          scales: { color: { range: { palette: 'annotation_severity', aliases } } },
        },
      });
    expect(withAliases({ resolved: 'ok', stale: 'neutral' })).toEqual([]);
    expect(withAliases({ resolved: 'fatal' })).not.toEqual([]);
  });

  // Palettes belong to the colour *scale*; a mark's `color` only ever picks the
  // value that determines the colour, or states a constant.
  it('rejects a palette name on a mark colour', () => {
    expect(
      issuesFor({ rule_y: { from: 'limits', y: 'Limit', color: { palette: 'severity' } } }),
    ).not.toEqual([]);
  });

  it('still requires `from` as soon as any channel is a column', () => {
    expect(issuesFor({ rule_y: { y: 'avg(Duration)' } })).not.toEqual([]);
    expect(issuesFor({ dot: { x: 1, y: 'Duration' } })).not.toEqual([]);
  });

  // The `from` requirement negates "every channel is a constant". An expression
  // is neither a number nor a `{ literal }`, so it fails that check and `from`
  // stays required — the safe direction, since the schema cannot know whether
  // the expression will resolve to a column or a constant.
  it('still requires `from` when a channel is an expression', () => {
    expect(issuesFor({ line_y: { y: { '@expr/get_context': 'measure' } } })).not.toEqual([]);
  });

  it('accepts an expression channel, per-item and whole', () => {
    expect(issuesFor({ line_y: { from: 'spans', y: { '@expr/get_context': 'measure' } } })).toEqual(
      [],
    );
    // One series varying while its siblings stay fixed.
    expect(
      issuesFor({ line_y: { from: 'spans', y: ['p50(D)', { '@expr/get': 'measure' }] } }),
    ).toEqual([]);
  });

  it('accepts an expression `where` and series `label`', () => {
    expect(
      issuesFor({
        line_y: {
          from: 'spans',
          y: 'avg(D)',
          where: {
            '@expr/case': {
              lookup: {
                from: { '@expr/get': 'scope' },
                cases: { errors: "Status = 'ERROR'" },
                default: '',
              },
            },
          },
          label: { '@expr/get_context': 'measure_name' },
        },
      }),
    ).toEqual([]);
  });

  it('still rejects an invalid channel on an all-constant mark (no unevaluated leak)', () => {
    expect(issuesFor({ line_y: { from: 't', y: 100, size: 5 } })).not.toEqual([]);
  });

  it('lets multi marks omit `from` when the plot supplies a shared one', () => {
    expect(
      issuesFor({
        multi: {
          from: 'spans',
          where: 'ServiceName = {svc:String}',
          marks: [{ line_y: { y: 'avg(Duration)' } }, { bar_y: { y: 'count()', x: 'StatusCode' } }],
        },
      }),
    ).toEqual([]);
  });

  it('requires each mark to resolve a `from` when the plot supplies none', () => {
    expect(issuesFor({ multi: { marks: [{ line_y: { y: 'avg(Duration)' } }] } })).not.toEqual([]);
    // …unless the mark is all-constant (a threshold needs no source).
    expect(
      issuesFor({
        multi: {
          marks: [{ line_y: { from: 'spans', y: 'avg(Duration)' } }, { rule_y: { y: 100 } }],
        },
      }),
    ).toEqual([]);
  });

  it('accepts a compact sparkline mark', () => {
    expect(issuesFor({ line_y: { from: 'spans', y: 'avg(Duration)', compact: true } })).toEqual([]);
  });

  it('accepts a value list with a parallel label list', () => {
    expect(
      issuesFor({
        line_y: {
          from: 'spans',
          y: ['avg(Duration)', 'quantile(0.95)(Duration)'],
          label: ['avg', 'p95'],
        },
      }),
    ).toEqual([]);
  });

  it('rejects a value channel on the wrong axis (`x1` is not a line option)', () => {
    expect(issuesFor({ line_y: { from: 't', y: 'Duration', x1: 'oops' } })).not.toEqual([]);
  });

  it('accepts a node `id` inside a single mark', () => {
    expect(issuesFor({ line_y: { from: 'spans', y: 'Duration', id: 'latency' } })).toEqual([]);
  });

  it('accepts a node `id` and panel props inside a multi plot', () => {
    expect(
      issuesFor({
        multi: {
          from: 'spans',
          marks: [{ line_y: { y: 'Duration' } }],
          id: 'overview',
          title: 'Overview',
        },
      }),
    ).toEqual([]);
  });

  it('rejects `id` / panel props as siblings of `multi`, blaming those keys and not `multi` itself', () => {
    const details = issueDetailsFor({
      multi: { from: 'spans', marks: [{ line_y: { y: 'Duration' } }] },
      id: 'overview',
      title: 'Overview',
    });
    // The flat tagged union blames only the two offending keys. A nested union
    // (marks | calendar | multi) instead reported `multi` — the one correct key
    // — as unmatched, and never listed `calendar` / `multi` as valid options.
    expect(details.map((d) => d.split(' :: ')[0])).toEqual(['/id', '/title', '/id', '/title']);
    expect(details[0]).toContain('"calendar","multi"');
  });

  it('accepts a node `id` inside a calendar mark', () => {
    expect(
      issuesFor({
        calendar: {
          from: 'spans',
          x: 'week',
          y: 'dow',
          color: 'count',
          interval: 'week',
          id: 'contrib',
        },
      }),
    ).toEqual([]);
  });

  it('rejects a malformed node `id`', () => {
    expect(issuesFor({ line_y: { from: 'spans', y: 'Duration', id: 'has/slash' } })).not.toEqual(
      [],
    );
  });
});
