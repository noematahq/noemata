import type { TimelineLabel } from '@noemata/frames/shared/blocks/nodes/blocks/timeline/timeline_element.ts';

/** Vertical geometry constants for the rail's label rows and connectors. */
export const RAIL_LAYOUT = {
  /** Row pitch: label height + inter-row gap. */
  rowStep: 25,
  /** Label rect height (single line + small vertical padding). */
  labelH: 18,
  /** Gap between the rail line and the nearest row on each side. */
  railGap: 10,
  /** Distance from the label edge down to the connector's horizontal corridor. */
  stepOffset: 3,
  /** Vertical inset for the connector's anchor at the rail. */
  connectorInset: 3,
  /** Horizontal gap between neighbouring labels on one row. */
  labelGap: 6,
  /** Padding between a label rect's left border and its text. */
  labelPadLeft: 8,
  /** Padding between a label's text and the rect's right border. */
  labelPadRight: 4,
  /** Border width of a label rect, px, counted into its width on each side. */
  labelBorder: 1,
  /** Width of the severity bar over a label rect's left edge. */
  labelBarW: 4,
  /** Widest a label rect gets, padding included; a longer caption truncates. */
  labelMaxW: 240,
  /** Room kept between the rail line and the strip edge on a side with no labels. */
  railPad: 10,
  /**
   * Horizontal inset of each rail row and the time axis. At 7 px, it matches
   * half the width of an active marker and keeps edge markers inside the rail.
   */
  stripInset: 7,
} as const;

/** How many rows fit into the given per-side pixel budget. */
export function rowCapacity(sideHeight: number): number {
  const { railGap, labelH, rowStep } = RAIL_LAYOUT;
  if (sideHeight < railGap + labelH) {
    return 0;
  }
  return 1 + Math.floor((sideHeight - railGap - labelH) / rowStep);
}

/** Y position of a placed label's top edge, relative to the strip. */
export function labelTop(
  placement: Pick<RailLabelPlacement, 'side' | 'tier'>,
  railY: number,
): number {
  const { railGap, labelH, rowStep } = RAIL_LAYOUT;
  if (placement.side === 'above') {
    return railY - railGap - labelH - placement.tier * rowStep;
  }
  return railY + railGap + placement.tier * rowStep;
}

/** Maps moment `t` to an x coordinate on a strip of `width` pixels. */
export function railX(t: number, domain: { start: number; end: number }, width: number): number {
  const span = domain.end - domain.start;
  return span === 0 ? 0 : ((t - domain.start) / span) * width;
}

/** Anchor points for one label connector. */
export interface ConnectorAnchors {
  /**
   * X positions for verticals to the rail, in ascending order. Includes one
   * position per visible covered event, at most one per pixel. If no covered
   * event is visible, contains the label moment's x.
   */
  groundXs: number[];
  /** Left and right ends of the horizontal corridor. */
  corridorLeft: number;
  corridorRight: number;
  /** Label rect's centre x — where the connector meets the label edge. */
  labelX: number;
  /** Label rect's rail-facing edge y. */
  labelEdgeY: number;
  /** Horizontal corridor y, one small offset from the label's rail-facing edge. */
  corridorY: number;
  /** Rail-facing y of the connector's ground vertical (offset from the rail line). */
  groundY: number;
}

/**
 * Returns the connector points from the label to the rail.
 * `eventXs` maps each visible `TimelineItem.index` to its x coordinate.
 */
export function connectorAnchors(
  placement: RailLabelPlacement,
  railY: number,
  eventXs: ReadonlyMap<number, number>,
): ConnectorAnchors {
  const { stepOffset, connectorInset, labelH } = RAIL_LAYOUT;
  const byPixel = new Map<number, number>();
  for (const index of placement.label.events) {
    const x = eventXs.get(index);
    if (x !== undefined) {
      byPixel.set(Math.round(x), x);
    }
  }
  const groundXs =
    byPixel.size === 0 ? [placement.xEvent] : [...byPixel.values()].sort((a, b) => a - b);
  const labelX = placement.left + placement.width / 2;
  const top = labelTop(placement, railY);
  const labelEdgeY = placement.side === 'above' ? top + labelH : top;
  const corridorY = placement.side === 'above' ? labelEdgeY + stepOffset : labelEdgeY - stepOffset;
  const groundY = placement.side === 'above' ? railY - connectorInset : railY + connectorInset;
  return {
    groundXs,
    corridorLeft: Math.min(labelX, groundXs[0]),
    corridorRight: Math.max(labelX, groundXs[groundXs.length - 1]),
    labelX,
    labelEdgeY,
    corridorY,
    groundY,
  };
}

/** The y range consumed by label rows on each side of the rail. */
export function labelZoneBounds(
  layout: Pick<RailLabelLayout, 'tiersAbove' | 'tiersBelow'>,
  railY: number,
): { above: number | null; below: number | null } {
  const { railGap, labelH, rowStep } = RAIL_LAYOUT;
  return {
    above:
      layout.tiersAbove === 0 ? null : railY - railGap - labelH - (layout.tiersAbove - 1) * rowStep,
    below:
      layout.tiersBelow === 0 ? null : railY + railGap + (layout.tiersBelow - 1) * rowStep + labelH,
  };
}

/**
 * A label with its caption measured. Width is independent of the strip, so a
 * resize re-runs only the placement arithmetic below.
 */
export interface MeasuredRailLabel {
  label: TimelineLabel;
  /** The single-line caption: the text, plus `×N` when the label stands for several events. */
  caption: string;
  /** Label rect width, px. */
  width: number;
}

/**
 * Returns the displayed label text, with `×N` appended when its count exceeds 1.
 */
export function railLabelCaption(
  label: TimelineLabel,
  displayText: (text: string) => string,
): string {
  const text = displayText(label.text);
  return label.count !== undefined && label.count > 1 ? `${text} ×${label.count}` : text;
}

/** Measure the captions of the labels, keeping their priority order. */
export function measureRailLabels(
  labels: readonly TimelineLabel[],
  measure: (text: string) => number,
  displayText: (text: string) => string,
): MeasuredRailLabel[] {
  return labels.map((label) => {
    const caption = railLabelCaption(label, displayText);
    const { labelPadLeft, labelPadRight, labelBorder } = RAIL_LAYOUT;
    const edges = labelPadLeft + labelPadRight + labelBorder * 2;
    return { label, caption, width: Math.ceil(measure(caption)) + edges };
  });
}

export interface RailLabelPlacement {
  label: TimelineLabel;
  caption: string;
  width: number;
  /** The label moment's x, px from the strip's left edge. */
  xEvent: number;
  /** Label rect's left edge, px from the strip's left edge. */
  left: number;
  /** Row index on its side, 0 closest to the rail. */
  tier: number;
  side: 'above' | 'below';
}

export interface RailLabelLayout {
  /** Placed labels, in the priority order they were placed. */
  placements: RailLabelPlacement[];
  /** Rows actually consumed on each side (≤ the caps given as input). */
  tiersAbove: number;
  tiersBelow: number;
  /** Labels that couldn't fit any row within {@link OFFSET_SLACK} of their moment. */
  dropped: MeasuredRailLabel[];
}

/** Max rows the layout may fill on each side of the rail. */
export interface RailLabelCaps {
  above: number;
  below: number;
}

/**
 * Slack a label may sit past its own width from directly above/below its
 * moment before it spills to a further-out row: the moment still lands under
 * the label rect at the widest offset, and this leaves connector reading.
 */
const OFFSET_SLACK = 24;

/** An occupied horizontal span on one row, px. */
interface Span {
  left: number;
  right: number;
}

/**
 * The free left edge nearest `preferred` for a rect of `width` on a row, kept
 * within `[0, maxLeft]` and a label gap clear of every occupied span. The
 * candidates are the preferred position and the positions flush against each
 * span's sides; `undefined` when none of them is free.
 */
function nearestFreeLeft(
  spans: readonly Span[],
  preferred: number,
  width: number,
  maxLeft: number,
): number | undefined {
  const { labelGap } = RAIL_LAYOUT;
  const clamp = (left: number) => Math.min(Math.max(left, 0), maxLeft);
  const candidates = [clamp(preferred)];
  for (const span of spans) {
    candidates.push(span.right + labelGap, span.left - labelGap - width);
  }
  let best: number | undefined;
  for (const left of candidates) {
    if (left < 0 || left > maxLeft) {
      continue;
    }
    const collides = spans.some(
      (span) => left < span.right + labelGap && left + width + labelGap > span.left,
    );
    if (collides) {
      continue;
    }
    if (best === undefined || Math.abs(left - preferred) < Math.abs(best - preferred)) {
      best = left;
    }
  }
  return best;
}

/**
 * Lay labels onto rows around the rail, in the order given: the first label
 * gets the best spot, and a later label only takes what is left. A label with
 * a fixed `side` only tries rows on that side. Rows above
 * and below share a single budget: a label picks the (side, tier) with the
 * least horizontal shift, lower tier winning ties, so labels balance across
 * sides instead of piling on one. A label that can't fit any row within
 * {@link OFFSET_SLACK} of its moment drops — its events' markers still render
 * on the rail and the hover card carries the text.
 */
export function layoutRailLabels(
  labels: readonly MeasuredRailLabel[],
  domain: { start: number; end: number },
  width: number,
  caps: RailLabelCaps,
): RailLabelLayout {
  const rows: Record<'above' | 'below', Span[][]> = { above: [], below: [] };
  const placements: RailLabelPlacement[] = [];
  const dropped: MeasuredRailLabel[] = [];
  const maxTier = Math.max(caps.above, caps.below);

  for (const measured of labels) {
    const xEvent = railX(measured.label.t, domain, width);
    // Cap captions at `labelMaxW` and the strip width to prevent horizontal
    // overflow in the panel body.
    const labelWidth = Math.min(measured.width, RAIL_LAYOUT.labelMaxW, width);
    const preferredLeft = xEvent - labelWidth / 2;
    const maxLeft = Math.max(width - labelWidth, 0);
    const limit = labelWidth + OFFSET_SLACK;

    let chosen: { side: 'above' | 'below'; tier: number; left: number } | undefined;
    for (let tier = 0; tier < maxTier && chosen === undefined; tier += 1) {
      let bestOffset = Infinity;
      for (const side of ['above', 'below'] as const) {
        if (
          tier >= caps[side] ||
          (measured.label.side !== undefined && measured.label.side !== side)
        ) {
          continue;
        }
        const left = nearestFreeLeft(rows[side][tier] ?? [], preferredLeft, labelWidth, maxLeft);
        if (left === undefined) {
          continue;
        }
        const offset = Math.abs(left - preferredLeft);
        if (offset <= limit && offset < bestOffset) {
          bestOffset = offset;
          chosen = { side, tier, left };
        }
      }
    }

    if (chosen === undefined) {
      dropped.push(measured);
      continue;
    }

    const sideRows = rows[chosen.side];
    while (sideRows.length <= chosen.tier) {
      sideRows.push([]);
    }
    sideRows[chosen.tier].push({ left: chosen.left, right: chosen.left + labelWidth });
    placements.push({
      label: measured.label,
      caption: measured.caption,
      width: labelWidth,
      xEvent,
      left: chosen.left,
      tier: chosen.tier,
      side: chosen.side,
    });
  }

  return {
    placements,
    tiersAbove: rows.above.length,
    tiersBelow: rows.below.length,
    dropped,
  };
}

/** A label layout plus where the rail line sits in the strip. */
export interface RailLayout {
  labels: RailLabelLayout;
  /** The rail line's y, px from the strip's top edge. */
  railY: number;
}

/**
 * Lay out the captions and position the rail in a strip of `height`. The
 * rail's position depends on the height and the fixed sides only, never on
 * how many rows the captions use, so it stays put as labels come and go.
 *
 * Unless some label is fixed `below`, the labels go above the rail with the
 * whole height and the rail sits at the bottom of the strip. When every label
 * is fixed `below`, they go below and the rail sits at the top. Otherwise each
 * side gets half the height and the rail sits between them.
 */
export function layoutRail(
  labels: readonly MeasuredRailLabel[],
  domain: { start: number; end: number },
  width: number,
  height: number,
): RailLayout {
  const { railPad } = RAIL_LAYOUT;
  const oneSide = rowCapacity(height - railPad);
  if (labels.length > 0 && labels.every((measured) => measured.label.side === 'below')) {
    return {
      labels: layoutRailLabels(labels, domain, width, { above: 0, below: oneSide }),
      railY: Math.min(railPad, height),
    };
  }
  if (labels.some((measured) => measured.label.side === 'below')) {
    const half = rowCapacity(height / 2);
    return {
      labels: layoutRailLabels(labels, domain, width, { above: half, below: half }),
      railY: height / 2,
    };
  }
  return {
    labels: layoutRailLabels(labels, domain, width, { above: oneSide, below: 0 }),
    railY: Math.max(height - railPad, 0),
  };
}
