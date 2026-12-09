import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';

/** The child slots of one accordion item. */
export type ElementAccordionItemChildren = {
  /** The header label; a string title arrives as `@block/text`. */
  title: Block;
  /** A block rendered at the end of the header; omitted when unauthored. */
  aside?: Block;
  /** The item's content; omitted when the item has no content block. */
  body?: Block;
};

/**
 * Element output for `@element/accordion`.
 *
 * - `value` / `setValue` — expanded item keys and their setter
 * - `multiple` — forwarded behavior flag
 * - `items` — item keys in display order
 * - `children` — every item's title, aside, and content, keyed by item key.
 *   Unlike `@element/tabs` (which emits only the selected child), an accordion
 *   can have several panels open at once, so all content is emitted and Chakra
 *   controls visibility. Keying by item key gives each subtree a stable,
 *   distinct node id, so toggling never remounts a panel and per-node state
 *   (e.g. reserved heights) stays put.
 */
type ElementAccordionInput = {
  value: string[];
  setValue: (value: string[]) => void;
  multiple: boolean;
  items: { key: string }[];
  children: Record<string, ElementAccordionItemChildren>;
};

export type ElementAccordion = {
  '@element/accordion': ElementAccordionInput;
};
