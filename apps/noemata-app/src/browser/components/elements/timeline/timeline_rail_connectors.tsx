import { useMemo, type CSSProperties } from 'react';
import {
  connectorAnchors,
  type ConnectorAnchors,
  type RailLabelLayout,
  type RailLabelPlacement,
} from './timeline_rail_layout.ts';

const REST_STROKE = 'var(--chakra-colors-border-emphasized)';
const HIGHLIGHT_STROKE = 'var(--chakra-colors-fg-muted)';
const BG_STRIPE = 'var(--chakra-colors-bg)';

interface AnchoredPlacement {
  placement: RailLabelPlacement;
  a: ConnectorAnchors;
}

/**
 * Draws connectors in three passes, which leave a 1 px gap where a rail-side
 * vertical crosses another connector's horizontal: the first draws the
 * corridors and label stubs, the second covers the verticals with 3 px
 * background stripes, and the third draws the verticals.
 */
function ConnectorLayer({
  anchored,
  stroke,
  strokeWidth,
  dimmed,
}: {
  anchored: readonly AnchoredPlacement[];
  stroke: string;
  strokeWidth: number;
  dimmed: ReadonlySet<number>;
}) {
  const strokeOpacity = (index: number) => (dimmed.has(index) ? 0.4 : undefined);
  return (
    <g stroke={stroke} strokeWidth={strokeWidth}>
      {anchored.map(({ placement, a }) => (
        <g
          key={`top-${placement.label.index}`}
          strokeOpacity={strokeOpacity(placement.label.index)}
        >
          <line x1={a.labelX} y1={a.labelEdgeY} x2={a.labelX} y2={a.corridorY} />
          <line x1={a.corridorLeft} y1={a.corridorY} x2={a.corridorRight} y2={a.corridorY} />
        </g>
      ))}
      {anchored.map(({ placement, a }) => (
        <g key={`v-bg-${placement.label.index}`} stroke={BG_STRIPE} strokeWidth={3}>
          {a.groundXs.map((x) => (
            <line key={x} x1={x} y1={a.corridorY} x2={x} y2={a.groundY} />
          ))}
        </g>
      ))}
      {anchored.map(({ placement, a }) => (
        <g key={`v-${placement.label.index}`} strokeOpacity={strokeOpacity(placement.label.index)}>
          {a.groundXs.map((x) => (
            <line key={x} x1={x} y1={a.corridorY} x2={x} y2={a.groundY} />
          ))}
        </g>
      ))}
    </g>
  );
}

const CONNECTOR_SVG_STYLE: CSSProperties = {
  position: 'absolute',
  inset: 0,
  width: '100%',
  height: '100%',
  overflow: 'visible',
  pointerEvents: 'none',
};

/**
 * Draws each label connector from the label edge to a horizontal corridor, with
 * a vertical to the rail at every visible covered event. A label with no
 * visible covered event gets one vertical at its moment.
 *
 * Highlighted connectors use a heavier stroke and are drawn over the other
 * connectors, which share corridor heights with them. Dimmed connectors use
 * reduced opacity.
 *
 * The measured strip size updates one frame after a resize. The SVG fills the
 * strip with CSS so its previous width cannot overflow the panel body and show
 * a scrollbar.
 */
export function RailConnectors({
  layout,
  railY,
  eventXs,
  highlighted,
  dimmed,
}: {
  layout: RailLabelLayout;
  railY: number;
  /** X of each event on the strip, px from its left edge, by `TimelineItem.index`. */
  eventXs: ReadonlyMap<number, number>;
  /** `TimelineLabel.index` of the connectors drawn at the heavier stroke, over the others. */
  highlighted: ReadonlySet<number>;
  /** `TimelineLabel.index` of the connectors drawn faded. */
  dimmed: ReadonlySet<number>;
}) {
  const anchored = useMemo(
    () =>
      layout.placements.map((placement) => ({
        placement,
        a: connectorAnchors(placement, railY, eventXs),
      })),
    [layout, railY, eventXs],
  );
  const isHighlighted = ({ placement }: AnchoredPlacement) =>
    highlighted.has(placement.label.index);
  return (
    <svg style={CONNECTOR_SVG_STYLE}>
      <ConnectorLayer
        anchored={anchored.filter((entry) => !isHighlighted(entry))}
        stroke={REST_STROKE}
        strokeWidth={1}
        dimmed={dimmed}
      />
      <ConnectorLayer
        anchored={anchored.filter(isHighlighted)}
        stroke={HIGHLIGHT_STROKE}
        strokeWidth={1.5}
        dimmed={dimmed}
      />
    </svg>
  );
}
