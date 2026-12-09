import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { ElementEmpty } from '@noemata/frames/shared/blocks/nodes/blocks/viz_empty_element.ts';
import {
  type KVDirection,
  type KVVariant,
} from '@noemata/frames-schema/blocks/nodes/blocks/kv/kv_schema.ts';

/**
 * Layout of a single label/value pair. Plain data only — the value *node*
 * lives in `children.values` (in column order across all sections), keeping the
 * element's node children a flat array the engine reduces and the component
 * re-associates by position (the `@block/table` pattern).
 */
export interface ElementKVColumn {
  /** Column label, or `null` when the column is unlabeled. */
  label: string | null;
  /** Whether the scalar value has no meaningful content and renders as a placeholder. */
  empty: boolean;
  /**
   * Whether the value is an authored block. A block value gets the value cell's
   * full width in `column` direction, so a width-filling block such as
   * `@block/progress` has room to draw.
   */
  block: boolean;
  /** Number of grid columns used by this value. */
  tracks: number;
}

/** A resolved section handed to `@element/kv`. */
export interface ElementKVSection {
  columns: ElementKVColumn[];
}

/**
 * Element output for `@element/kv`.
 *
 * The grouped `sections` layout is plain data on the props; the value nodes
 * ride in `children.values` as a record keyed by `kvValueKey` (one per
 * column, counted across sections in order), which the component walks back
 * into the layout. Keeping nodes in a flat children record — rather than nested
 * inside the section objects — is what lets the engine reduce them and the
 * `children`→`ReactNode` prop mapping resolve.
 */
export interface ElementKVInput {
  /** Grouped section/column layout. Value nodes are in `children.values`. */
  sections: ElementKVSection[];
  /** Whether the sections render as one accordion, with `children.titles` as its headers. */
  accordion: boolean;
  /** Resolved pair layout (authored `direction`, defaulted). */
  direction: KVDirection;
  /** Resolved record surface (authored `variant`, defaulted). */
  variant: KVVariant;
  children: {
    /** Value nodes in column order across all sections, under `kvValueKey`. */
    values: Record<string, Node>;
    /** Header blocks of the titled sections, keyed by section index. */
    titles: Record<string, Block>;
    /**
     * The block's empty state, present exactly when its result is empty — see
     * {@link ElementEmptyInput}, whose presence is the verdict. Render it in the
     * box the chart would have filled.
     */
    empty?: ElementEmpty;
  };
}

export type ElementKV = {
  '@element/kv': ElementKVInput;
};
