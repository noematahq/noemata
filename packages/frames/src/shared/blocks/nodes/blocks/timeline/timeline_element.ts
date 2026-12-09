import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { DetectionSeverity } from '../detection_severity.ts';
import type { ElementEmpty } from '../viz_empty_element.ts';

/**
 * Severity vocabulary of a timeline event — the shared detection vocabulary,
 * colored through {@link DETECTION_SEVERITY_COLOR} so a timeline event and a
 * plot change annotation of the same severity read the same tone.
 */
export type TimelineSeverity = DetectionSeverity;

export interface TimelineItem {
  /**
   * Index of the event's source row, the identity click/selection resolves
   * against.
   */
  index: number;
  /** The event's moment, epoch ms. */
  t: number;
  /** Present on a window row: the window runs from `t` to `end`. */
  window?: TimelineItemWindow;
  /** Display label — what the event was. */
  label: string;
  severity: TimelineSeverity;
  /** Caption detail rendered after the time in the hover card. */
  detail?: string;
  /** The alert transition the row is, shown as a badge before the label; absent or empty shows none. */
  transition?: string;
  /** The change as a before → after pair, when the event carries one. */
  before?: string;
  after?: string;
  /** Index into {@link TimelineFacet.rows} of the row the event is drawn in. Present on a rail with `fy`. */
  row?: number;
}

/** The span of a window event. */
interface TimelineItemWindow {
  /** Epoch ms, or `null` while the window is still in progress (drawn to the domain edge). */
  end: number | null;
}

/**
 * A rail caption: one row of the labels table, with the source-row indices of
 * the events it covers.
 */
export interface TimelineLabel {
  /** Index of the label's row in the labels table, the identity a click binds. */
  index: number;
  /** The label's moment, epoch ms. */
  t: number;
  text: string;
  severity: TimelineSeverity;
  /** How many events the label stands for, when the labels table carries a count. */
  count?: number;
  /** The side of the rail the label is fixed to; absent, it may take either side. */
  side?: TimelineLabelSide;
  /** `TimelineItem.index` of every event the label covers. */
  events: number[];
  /** Index into {@link TimelineFacet.rows} of the row the label is placed in. Present on a rail with `fy`. */
  row?: number;
}

/** The `fy` rows of a rail: one line of markers per row over a shared time axis. */
export interface TimelineFacet {
  /** The row titles in display order. */
  rows: string[];
  /** Whether the row titles are drawn. */
  axis: boolean;
  /** Height of each row in pixels. Absent, the rows divide the strip's height. */
  rowHeight?: number;
}

/** A side of the rail a caption is placed on. */
export type TimelineLabelSide = 'above' | 'below';

/** A toggle chip above the rail: one row of the chips table. */
export interface TimelineChip {
  /** Index of the chip's row in the chips table. */
  index: number;
  label: string;
  severity: TimelineSeverity;
  count?: number;
  /** `TimelineItem.index` of every event the chip covers. */
  events: number[];
}

/** Which layout the element renders — the discriminated `display` slot resolved. */
export type TimelineLayout = 'rail' | 'tall';

/**
 * The tall variant's per-block resolved layout config — what the reducer
 * decided about density and cap after reading the authored `display.tall`.
 */
export interface TimelineTallConfig {
  /** Compact rows: one-line, no caption, smaller marker. */
  compact: boolean;
  /** Resolved row height — the caller drops the caption at `'1'`. */
  rowHeight: '1' | '1.5';
  /** Max rows shown in place; extras fall into the drawer. */
  cap: number;
}

/**
 * `aria-haspopup` value advertised on each clickable item, derived from the
 * `click` triggerable's kind. Only present when `click` was supplied.
 */
export type TimelineItemAriaHasPopup = TriggerableAriaHasPopup;

export interface ElementTimelineInput {
  /** Rail (a wide axis-aligned strip) or tall (a latest-first feed). */
  layout: TimelineLayout;
  /** Events sorted by time ascending; each keeps its source-row `index`. */
  items: TimelineItem[];
  /**
   * The time domain (epoch ms) the rail maps onto its width — the ambient
   * timerange when one is in scope, the data extent otherwise.
   */
  domain: { start: number; end: number };
  /** Rail captions in placement priority order. Absent without authored `labels`. */
  labels?: TimelineLabel[];
  /** Rail toggle chips in table order. Absent without authored `chips`. */
  chips?: TimelineChip[];
  /** The rail's rows. Absent without authored `fy`. */
  fy?: TimelineFacet;
  /**
   * True while any `defer` entry the block declared is still in flight. Tall
   * rows read their `append` block's data from a defer entry, so a pending
   * flag lets the feed reserve room for the block before its data lands.
   */
  pendingDefers?: boolean;
  /** Resolved tall-variant config, present when `layout === 'tall'`. */
  tall?: TimelineTallConfig;
  onItemClick?: (item: TimelineItem) => void;
  /** Activates a caption's triggerable with its label row bound. */
  onLabelClick?: (label: TimelineLabel) => void;
  /** ARIA `aria-haspopup` advertised on clickable captions. */
  labelAriaHasPopup?: TimelineItemAriaHasPopup;
  /**
   * Activate the tall variant's `overflow.cap.click` triggerable. Present when
   * the block authored `display.tall.overflow.cap.click`. The feed still
   * expands in place if this is absent and rows are capped.
   */
  onMoreClick?: () => void;
  /** ARIA `aria-haspopup` advertised on the "… N more" link. */
  moreAriaHasPopup?: TimelineItemAriaHasPopup;
  /** ARIA `aria-haspopup` advertised on clickable items. */
  itemAriaHasPopup?: TimelineItemAriaHasPopup;
  /** Index of the item whose detail surface is open; it renders selected. */
  selectedIndex?: number;
  /** Index of the label whose detail surface is open; it renders selected. */
  selectedLabelIndex?: number;
  children?: {
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmpty}, whose presence is the verdict.
     */
    empty?: ElementEmpty;
    /**
     * The item-scoped triggerable surface (e.g. a drawer) when an item is
     * selected. The triggerable's component portals itself; the timeline just
     * keeps it mounted while present.
     */
    detail: Node | null;
    /** The caption trigger's `click` surface for the selected caption. */
    labelDetail?: Node | null;
    /**
     * Resolved `@element/link` anchors aligned with events by `item.index`.
     * With `onItemClick` also present, each event is a peek: an unmodified
     * click or Enter activates it.
     */
    itemLinks?: Node[];
    /** Resolved caption links aligned with labels by `label.index`. */
    labelLinks?: Node[];
    /**
     * Tall's per-row `append` block, one entry per item aligned to `items`
     * by `item.index`. Each entry is a `@block/context` wrapping the
     * authored `append`, with the event row's columns bound as
     * `@expr/literal`s; null when no `append` was authored or on the rail
     * variant.
     */
    appends?: Array<Node | null>;
    /**
     * The "… N more" activator's triggerable surface (e.g. a drawer) once
     * clicked. Same lifecycle as `detail`. Null until an activation and
     * whenever the surface closes.
     */
    more?: Node | null;
  };
}

export type ElementTimeline = {
  '@element/timeline': ElementTimelineInput;
};
