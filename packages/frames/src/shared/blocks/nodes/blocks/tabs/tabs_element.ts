import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ResolvedHrefTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';

/**
 * One trigger in the strip.
 *
 * `to` is what separates the two arms at this boundary: a trigger that carries
 * one navigates, and the live route decides whether it is current; a trigger
 * without one is driven by `selectedTab`.
 */
export interface ElementTabsTrigger {
  key: string;
  title: string;
  /**
   * Where the trigger navigates, resolved. Absent on an in-page strip, and on a
   * navigating trigger whose target resolved empty — which renders inert.
   */
  to?: ResolvedHrefTarget;
}

/**
 * Element output for `@element/tabs` — a row of triggers over the content under
 * them. Both authored arms reduce to this: which trigger is current is already
 * decided here, so the component renders one shape either way.
 */
type ElementTabsInput = {
  tabs: ElementTabsTrigger[];
  /**
   * The current trigger's key. On a navigating strip this is the deepest target
   * containing the frame being rendered, or absent when none does.
   */
  selectedTab?: string;
  /** Absent when the binding is read-only, or when the strip navigates. */
  setSelectedTab?: StateSetter<string>;
  /**
   * The content under the strip — at most one entry, keyed by whatever
   * produced it (the selected tab's id, or the navigating arm's slot).
   *
   * Keying it rather than passing the block at a single positional slot gives
   * each tab's subtree a stable, distinct node id, so per-node persisted state
   * (notably reserved heights) doesn't bleed from one tab into the next. The
   * key is for node identity; the component renders whatever single entry is
   * there. Empty when there is nothing to render.
   */
  children: Record<string, Block>;
};

export type ElementTabs = {
  '@element/tabs': ElementTabsInput;
};
