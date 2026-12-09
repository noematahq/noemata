import type { ColorChannelKind } from '@noemata/frames/shared/blocks/nodes/blocks/color_scale/color_channel_kind.ts';
import type {
  FieldFilterTarget,
  ScopedFieldFilterRequest,
} from '@noemata/frames-schema/blocks/field_filter.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import {
  type WaffleShape,
  type WaffleFillOrigin,
} from '@noemata/frames-schema/blocks/nodes/blocks/waffle/waffle_schema.ts';
import type { ResolvedHierarchyColorScale } from '@noemata/frames-schema/blocks/nodes/blocks/hierarchy/hierarchy_color_scale.ts';
import { type TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Format } from '@noemata/format/format.ts';

export interface ElementWaffleInput {
  /**
   * Cells sorted for rendering: groups by size descending (ties by name), and
   * within a group by numeric `colorValue` descending nulls-last — falling back
   * to `fillFraction`, then label — so the hottest cells lead each section.
   */
  cells: WaffleCell[];
  /** Sections in render order; `count` is the pre-truncation group size. */
  groups: WaffleGroup[];
  shape: WaffleShape;
  /** Distance between cells in px. */
  gap: number;
  /** Where a partial `fill` grows from. */
  fillOrigin: WaffleFillOrigin;
  /** Authored `scales.color`, resolved against the frame-shared assignment. */
  colorScale?: ResolvedHierarchyColorScale;
  /**
   * The authored `color` / `fill` column names. A view scalar title replaces
   * the column name in the tooltip row label when one is available.
   */
  colorColumn?: string;
  fillColumn?: string;
  /** Display labels the `color` / `fill` columns declare (their view scalar titles). */
  colorLabel?: string;
  fillLabel?: string;
  colorKind: ColorChannelKind;
  colorFormat?: Format;
  /** Row count before the `limit` cap — drives the "Showing N of M" footer. */
  totalCount: number;
  /** Whether to show the legend above the map. */
  legend: boolean;
  /**
   * Called with the clicked cell's id. Only present when the row trigger has a
   * `click`. With `children.cellLinks` also present, the cell is a peek: an
   * unmodified click or Enter activates it.
   */
  onCellClick?: (cellId: string) => void;
  /** ARIA `aria-haspopup` advertised on cells that open a triggerable. */
  cellAriaHasPopup?: TriggerableAriaHasPopup;
  /**
   * Called with the clicked group label's name. Only present when the group
   * trigger has a `click`. With `children.groupLinks` also present, the label
   * is a peek.
   */
  onGroupClick?: (group: string) => void;
  /** ARIA `aria-haspopup` advertised on group labels that open a triggerable. */
  groupAriaHasPopup?: TriggerableAriaHasPopup;
  /**
   * The categorical `color` column a legend filter action targets, with the
   * view tables that carry it — present only when `color` is a filterable view
   * column and a `FilterContext` is in scope.
   */
  colorFilter?: FieldFilterTarget;
  /** Toggle a field predicate in the surrounding `FilterContext`. */
  onToggleFilter?: (request: ScopedFieldFilterRequest) => void;
  /** Labels of currently-active own filters, for marking active menu actions. */
  activeFilterLabels?: ReadonlySet<string>;
  children?: {
    /**
     * The cell-scoped triggerable surface (e.g. a drawer) when a cell is
     * selected in click mode. The triggerable's component portals itself; the
     * waffle just keeps it mounted while present.
     */
    detail: Node | null;
    /**
     * One resolved `@element/link` anchor per cell, aligned to `cells` by
     * index. `null` when the row trigger has no `link`.
     */
    cellLinks: Node[] | null;
    /** Like {@link detail}, for a selected group label. */
    groupDetail: Node | null;
    /**
     * One resolved `@element/link` per group, aligned to `groups` by index,
     * rendered inline as the group's label. `null` when the group trigger has
     * no `link`.
     */
    groupLinks: Node[] | null;
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
}

export type ElementWaffle = {
  '@element/waffle': ElementWaffleInput;
};

/** One entity cell, in render order. */
export interface WaffleCell {
  /** Stable identity across refreshes: the (group, entity) pair. */
  id: string;
  entity: string;
  label: string;
  group: string | null;
  colorValue: unknown;
  /** Clamped to `[0, 1]`; `null` (no `fill` column or a null share) renders solid. */
  fillFraction: number | null;
}

/** One section of the map, in render order, with its pre-truncation size. */
export interface WaffleGroup {
  name: string | null;
  count: number;
}
