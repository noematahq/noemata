import { describe, expect, it } from 'vitest';
import { testInterning } from '@noemata/sql/testing/test_interning.ts';
import { pageDocumentKind } from '../../../../../document/page_document_kind.ts';
import { FrameValidationError } from '../../../../../store/frame_store_errors.ts';
import { validatePageDefinition } from '../../../../../store/validate_page_definition.ts';
import { MergedDocument } from '../../../../../document/merged_document.ts';

/**
 * Schema validation for `annotations` on `@block/plot` — the three variants
 * (`point` / `range` / `threshold`), the merged `color` slot's two forms, the
 * `at` comparator variants, and the "not on calendar" rule. Every accepted
 * shape mirrors an authored example the storybook renders.
 */

function issuesFor(plot: unknown): string[] {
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
      return error.issues.map((i) => i.message);
    }
    throw error;
  }
}

const BASE_LINE = { from: 'm', y: 'V' } as const;

describe('@block/plot annotations schema', () => {
  it('accepts a point annotation with a severity colour', () => {
    expect(
      issuesFor({
        line_y: {
          ...BASE_LINE,
          annotations: [
            {
              point: {
                from: 'deploys',
                x: 'deployed_at',
                color: { severity: { literal: 'info' } },
              },
            },
          ],
        },
      }),
    ).toEqual([]);
  });

  it('accepts a range annotation with fill_opacity', () => {
    expect(
      issuesFor({
        line_y: {
          ...BASE_LINE,
          annotations: [
            {
              range: {
                from: 'incidents',
                x1: 'started_at',
                x2: 'resolved_at',
                color: { severity: { literal: 'critical' } },
                fill_opacity: 0.1,
              },
            },
          ],
        },
      }),
    ).toEqual([]);
  });

  it('accepts each ValueComparator variant on threshold', () => {
    for (const at of [
      { above: 500 },
      { below: 100 },
      { between: [400, 500] },
      { outside: [400, 500] },
    ] as const) {
      expect(
        issuesFor({
          line_y: {
            ...BASE_LINE,
            annotations: [{ threshold: { at, color: { severity: { literal: 'warning' } } } }],
          },
        }),
      ).toEqual([]);
    }
  });

  it('accepts an expression for the comparator and for an operand', () => {
    for (const at of [
      { '@expr/get': 'condition' },
      { above: { '@expr/get': 'condition.above' } },
    ]) {
      expect(issuesFor({ line_y: { ...BASE_LINE, annotations: [{ threshold: { at } }] } })).toEqual(
        [],
      );
    }
  });

  it('accepts a raw channel colour (constant literal or column)', () => {
    for (const color of [{ literal: '#0af' }, 'severity_hex']) {
      expect(
        issuesFor({
          line_y: {
            ...BASE_LINE,
            annotations: [{ point: { from: 'deploys', x: 'deployed_at', color } }],
          },
        }),
      ).toEqual([]);
    }
  });

  it('accepts a constant-only annotation (no `from`, no column channels)', () => {
    expect(
      issuesFor({
        line_y: {
          ...BASE_LINE,
          annotations: [{ threshold: { at: { above: 500 }, label: 'SLO 500 ms' } }],
        },
      }),
    ).toEqual([]);
  });

  it('accepts annotations on a multi plot', () => {
    expect(
      issuesFor({
        multi: {
          marks: [{ line_y: { from: 'm', y: 'V' } }],
          annotations: [
            { threshold: { at: { above: 100 }, color: { severity: { literal: 'warning' } } } },
          ],
        },
      }),
    ).toEqual([]);
  });

  it('rejects a point annotation without an `x`', () => {
    const issues = issuesFor({
      line_y: {
        ...BASE_LINE,
        annotations: [{ point: { color: { severity: { literal: 'info' } } } }],
      },
    });
    expect(issues.length).toBeGreaterThan(0);
  });

  it('rejects a range annotation missing an edge', () => {
    const issues = issuesFor({
      line_y: {
        ...BASE_LINE,
        annotations: [{ range: { from: 'incidents', x1: 'started_at' } }],
      },
    });
    expect(issues.length).toBeGreaterThan(0);
  });

  it('accepts a severity literal (enum constraint lifted with ExpressibleChannelSpec widening)', () => {
    // `severity` is now `ExpressibleChannelSpec`, so the schema no longer
    // constrains the `{ literal }` string to the palette enum — an unknown
    // severity falls through to an empty palette entry at lowering time
    // rather than being rejected at schema validation.
    const issues = issuesFor({
      line_y: {
        ...BASE_LINE,
        annotations: [
          { point: { from: 'd', x: 't', color: { severity: { literal: 'critical' } } } },
        ],
      },
    });
    expect(issues).toEqual([]);
  });

  it('rejects annotations on a calendar plot', () => {
    const issues = issuesFor({
      calendar: {
        from: 'm',
        x: 'Bucket',
        y: 'Weekday',
        color: 'Count',
        annotations: [{ threshold: { at: { above: 1 } } }],
      },
    });
    expect(issues.length).toBeGreaterThan(0);
  });
});
