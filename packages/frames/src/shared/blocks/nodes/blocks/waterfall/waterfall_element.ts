import type { Format } from '@noemata/format/format.ts';
import type { BackgroundColor } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { ColorChannelKind } from '../color_scale/color_channel_kind.ts';
import type { ElementEmpty } from '../viz_empty_element.ts';

/**
 * What colours a span, in two disjoint forms so nothing downstream has to
 * arbitrate between them:
 *
 * - `token` — a semantic fill named outright, for the in-app consumers that
 *   know the meaning (the debug panel marks a failed query red).
 * - `value` — the raw reading of the block's `color` channel, which
 *   {@link WaterfallColorChannel.scale} turns into a colour.
 */
export type WaterfallEventColor = { token: BackgroundColor } | { value: unknown };

export interface WaterfallEventHeader {
  label: React.ReactNode;
  /** Secondary line under the label — the span's service, target, or peer. */
  subtitle?: React.ReactNode;
  color?: WaterfallEventColor;
}

interface WaterfallTooltip {
  label: React.ReactNode;
}

/**
 * One measured phase inside a span. The debug panel divides a query into the
 * hops that served it, from the wait for a permit to the client's own decode.
 *
 * Phases stack from the span's start in the order given and are drawn over the
 * bar, so time that no phase accounts for keeps the bar's own fill. A phase of
 * zero duration is not drawn.
 */
export interface WaterfallEventSegment {
  /** Phase name, shown in the span's tooltip (e.g. `Database`). */
  label: string;
  /** How long the phase took, in the same unit as {@link WaterfallEvent.duration}. */
  duration: number;
  /** Fill for the phase, from the same token vocabulary as a span's `{ token }` colour. */
  color: BackgroundColor;
}

export interface WaterfallEvent {
  id: string;
  parentId: string | null;
  duration: number;
  start: number;
  end: number;
  header: React.ReactNode | WaterfallEventHeader;
  tooltip?: React.ReactNode | WaterfallTooltip;
  /**
   * Measured phases within the span, drawn inside its bar and listed in its
   * tooltip — see {@link WaterfallEventSegment}. An in-app channel, with no
   * authored counterpart on the block.
   */
  segments?: WaterfallEventSegment[];
}

/**
 * The resolved `color` channel — present exactly when the block authored one,
 * so its absence is what puts every span on the neutral fill.
 */
export interface WaterfallColorChannel {
  /** Whether the values ramp or are assigned individually. */
  kind: ColorChannelKind;
  /** Authored `scales.color`, resolved against the frame-shared assignment. */
  scale?: ResolvedHierarchyColorScale;
  /** Formats the tooltip reading and the threshold-bin legend labels. */
  format?: Format;
}

interface WaterfallDisplayNested {
  nested: {};
}

interface WaterfallDisplayFlat {
  flat: {};
}

export type WaterfallDisplay = WaterfallDisplayNested | WaterfallDisplayFlat;

/**
 * `aria-haspopup` value the waterfall advertises on each clickable span row,
 * derived from the `click` triggerable's kind. Only present when `click` was
 * supplied.
 */
export type WaterfallRowAriaHasPopup = 'dialog' | 'menu' | 'listbox' | 'tree' | 'grid' | true;

interface ElementWaterfallInput {
  events: WaterfallEvent[];
  onHeaderClick?: (event: WaterfallEvent) => void;
  onBarClick?: (event: WaterfallEvent) => void;
  display?: WaterfallDisplay;
  collapseThreshold?: number;
  /**
   * Optional custom filter matcher. Called when the header is a React node
   * (non-string) so the consumer can decide if an event matches a query string.
   * If not provided, only string labels are matched.
   */
  matchEvent?: (event: WaterfallEvent, query: string) => boolean;
  /** ARIA `aria-haspopup` advertised on clickable span rows. */
  rowAriaHasPopup?: WaterfallRowAriaHasPopup;
  /** Id of the span whose detail surface is open; its row renders selected. */
  expandedId?: string;
  /** How the events' `{ value }` colours resolve. See {@link WaterfallColorChannel}. */
  colorChannel?: WaterfallColorChannel;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
    /**
     * The span-scoped triggerable surface (e.g. a drawer) when a span is
     * selected. The triggerable's component portals itself; the waterfall just
     * keeps it mounted while present.
     */
    detail: Node | null;
  };
}

export type ElementWaterfall = {
  '@element/waterfall': ElementWaterfallInput;
};
