import { describe, expect, it } from 'vitest';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import { Table } from '@noemata/table/table.ts';
import { lowerAnnotations, pinAnnotationsToTopRow } from './annotation_lower.ts';
import type { ResolvedPlotAnnotation } from './annotation_resolve.ts';

/**
 * Unit tests for {@link lowerAnnotations} — the pure function that takes
 * resolved annotations plus their (already-fetched) data tables and produces
 * `MarkWithDataTable[]`. Every test hands the lowering a small in-memory
 * table so the assertions read against a concrete row set.
 */

const SEVERITY_COLOR = 'var(--chakra-colors-chart-annotation_severity-';

function serialize(mark: unknown): { type: string; options: Record<string, unknown> } {
  const { type, value } = fromExternalVariant(mark as object);
  return { type, options: value as Record<string, unknown> };
}

const CONSTANT_TABLE = Table.fromDocuments([{}]);

describe('lowerAnnotations', () => {
  it('lowers a point annotation to a ruleX plus a top-anchored dot marker (default)', () => {
    const deploys = Table.fromArrays({ deployed_at: [1, 2, 3] });
    const annotations: ResolvedPlotAnnotation[] = [
      { point: { from: 'deploys', x: 'deployed_at', color: { severity: { literal: 'info' } } } },
    ];
    const marks = lowerAnnotations(annotations, [deploys]);
    expect(marks.map((m) => serialize(m.mark).type)).toEqual(['ruleX', 'dot']);
    const rule = serialize(marks[0]!.mark);
    expect(rule.options.x).toBe('deployed_at');
    expect(rule.options.stroke).toEqual({ literal: `${SEVERITY_COLOR}info)` });
    const marker = serialize(marks[1]!.mark);
    expect(marker.options).toMatchObject({
      x: 'deployed_at',
      frameAnchor: 'top',
      fill: { literal: `${SEVERITY_COLOR}info)` },
    });
    expect(marks[0]!.table.numRows).toBe(3);
  });

  it('binds an annotation facet channel on every mark it lowers to', () => {
    const changes = Table.fromArrays({ at: [1, 2], service: ['a', 'b'], kind: ['spike', 'step'] });
    const marks = lowerAnnotations(
      [{ point: { from: 'changes', x: 'at', fy: 'service', label: 'kind' } }],
      [changes],
    );
    expect(marks.map((m) => serialize(m.mark).type)).toEqual(['ruleX', 'dot', 'text']);
    for (const mark of marks) {
      expect(serialize(mark.mark).options.fy).toBe('service');
    }
    const [rect] = lowerAnnotations(
      [{ range: { from: 'w', x1: 'at', x2: 'at', fx: 'region' } }],
      [changes],
    );
    expect(serialize(rect!.mark).options).toMatchObject({ x1: 'at', x2: 'at', fx: 'region' });
  });

  it('pins an unfaceted caption and marker to the top fy row; the rule still spans every row', () => {
    const table = Table.fromArrays({ at: [1], service: ['b'], kind: ['deploy'] });
    const lowered = lowerAnnotations(
      [
        { point: { from: 'd', x: 'at', label: 'kind' } },
        { point: { from: 'd', x: 'at', fy: 'service', label: 'kind' } },
      ],
      [table, table],
    );
    const marks = pinAnnotationsToTopRow(lowered, 'a');
    expect(marks.map((m) => [serialize(m.mark).type, serialize(m.mark).options.fy])).toEqual([
      ['ruleX', undefined],
      ['dot', '__annotation_row'],
      ['text', '__annotation_row'],
      ['ruleX', 'service'],
      ['dot', 'service'],
      ['text', 'service'],
    ]);
    expect(marks[1]!.table.getChild('__annotation_row').toArray()).toEqual(['a']);
    expect(pinAnnotationsToTopRow(lowered, undefined)).toBe(lowered);
  });

  it('renders a ring marker when marker: ring is authored', () => {
    const [, marker] = lowerAnnotations(
      [
        {
          point: {
            from: 't',
            x: 'x',
            marker: 'ring',
            color: { severity: { literal: 'critical' } },
          },
        },
      ],
      [Table.fromArrays({ x: [1] })],
    );
    const { options } = serialize(marker!.mark);
    expect(options.fill).toEqual({ literal: 'none' });
    expect(options.stroke).toEqual({ literal: `${SEVERITY_COLOR}critical)` });
  });

  it('emits no marker when marker: none is authored', () => {
    const marks = lowerAnnotations(
      [
        {
          point: { from: 't', x: 'x', marker: 'none', color: { severity: { literal: 'neutral' } } },
        },
      ],
      [Table.fromArrays({ x: [1] })],
    );
    expect(marks.map((m) => serialize(m.mark).type)).toEqual(['ruleX']);
  });

  it('maps line: dashed to a dashed stroke_dasharray', () => {
    const annotations: ResolvedPlotAnnotation[] = [
      {
        point: {
          from: 't',
          x: 'x',
          line: { literal: 'dashed' },
          color: { severity: { literal: 'critical' } },
        },
      },
    ];
    const [rule] = lowerAnnotations(annotations, [Table.fromArrays({ x: [1] })]);
    expect(serialize(rule!.mark).options.stroke_dasharray).toBe('4 3');
  });

  it('passes a raw channel colour through unchanged', () => {
    const annotations: ResolvedPlotAnnotation[] = [
      { point: { from: 't', x: 'x', color: { literal: '#0af' } } },
    ];
    const [rule] = lowerAnnotations(annotations, [Table.fromArrays({ x: [1] })]);
    expect(serialize(rule!.mark).options.stroke).toEqual({ literal: '#0af' });
  });

  it('lowers a range annotation to a rect between x1 and x2 with the default fill_opacity', () => {
    const incidents = Table.fromArrays({
      started_at: [10],
      resolved_at: [50],
    });
    const [only] = lowerAnnotations(
      [
        {
          range: {
            from: 'incidents',
            x1: 'started_at',
            x2: 'resolved_at',
            color: { severity: { literal: 'critical' } },
          },
        },
      ],
      [incidents],
    );
    const { type, options } = serialize(only!.mark);
    expect(type).toBe('rect');
    expect(options.x1).toBe('started_at');
    expect(options.x2).toBe('resolved_at');
    expect(options.fill).toEqual({ literal: `${SEVERITY_COLOR}critical)` });
    expect(options.fill_opacity).toBe(0.07);
  });

  it('lowers a threshold {above: y} to a single ruleY, dashed by default', () => {
    const [only] = lowerAnnotations(
      [{ threshold: { at: { above: 500 }, color: { severity: { literal: 'warning' } } } }],
      [CONSTANT_TABLE],
    );
    const { type, options } = serialize(only!.mark);
    expect(type).toBe('ruleY');
    expect(options.y).toBe(500);
    expect(options.stroke_dasharray).toBe('4 3');
    expect(options.stroke).toEqual({ literal: `${SEVERITY_COLOR}warning)` });
  });

  it('draws nothing for a threshold whose comparator or operand resolved to null', () => {
    expect(lowerAnnotations([{ threshold: { at: null } }], [CONSTANT_TABLE])).toEqual([]);
    expect(lowerAnnotations([{ threshold: { at: { above: null } } }], [CONSTANT_TABLE])).toEqual(
      [],
    );
  });

  it('lowers a threshold {between: [y1, y2]} to two ruleY marks', () => {
    const marks = lowerAnnotations(
      [{ threshold: { at: { between: [400, 500] }, color: { severity: { literal: 'info' } } } }],
      [CONSTANT_TABLE],
    );
    expect(marks).toHaveLength(2);
    expect(marks.map((m) => serialize(m.mark).options.y)).toEqual([400, 500]);
  });

  it('emits a breach rect anchored to the threshold with a render transform', () => {
    const marks = lowerAnnotations(
      [
        {
          threshold: {
            at: { above: 500 },
            color: { severity: { literal: 'critical' } },
            breach_opacity: 0.1,
          },
        },
      ],
      [CONSTANT_TABLE],
    );
    expect(marks).toHaveLength(2);
    const rect = serialize(marks[1]!.mark);
    expect(rect.type).toBe('rect');
    // The rect pins y1=y2=threshold so the y-scale extends only to that value
    // (not past it), and Plot's `render` hook stretches the rect to the frame
    // top at render time using the resolved y-scale.
    expect(rect.options).toMatchObject({
      y1: 500,
      y2: 500,
      fill_opacity: 0.1,
    });
    expect(typeof (rect.options as { render?: unknown }).render).toBe('function');
  });

  it('emits two breach rects for an `outside` threshold', () => {
    const marks = lowerAnnotations(
      [
        {
          threshold: {
            at: { outside: [200, 500] },
            color: { severity: { literal: 'warning' } },
            breach_opacity: 0.1,
          },
        },
      ],
      [CONSTANT_TABLE],
    );
    // Two ruleY (200, 500) + two rect (below 200, above 500).
    expect(marks.map((m) => serialize(m.mark).type)).toEqual(['ruleY', 'ruleY', 'rect', 'rect']);
    expect(serialize(marks[2]!.mark).options).toMatchObject({ y1: 200, y2: 200 });
    expect(serialize(marks[3]!.mark).options).toMatchObject({ y1: 500, y2: 500 });
  });

  it('lowers multiple annotations in the order they were authored', () => {
    const marks = lowerAnnotations(
      [
        { point: { x: 'x', color: { severity: { literal: 'info' } }, marker: 'none' } },
        { threshold: { at: { above: 100 } } },
      ],
      [Table.fromArrays({ x: [1] }), CONSTANT_TABLE],
    );
    expect(marks.map((m) => serialize(m.mark).type)).toEqual(['ruleX', 'ruleY']);
  });
});
