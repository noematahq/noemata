import type { ExpressibleString } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type {
  Triggerable,
  TriggerableAriaHasPopup,
} from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { RowLinkTarget } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import type {
  ExpressibleRowTrigger,
  RowTrigger,
} from '@noemata/frames-schema/blocks/nodes/row_trigger.ts';
import { fromExternalVariant } from '@noemata/std/variant.ts';
import type { Size } from '@noemata/frames-schema/blocks/nodes/blocks/constants.ts';
import { useAsyncValue } from '../../runtime/hooks/use_async_value.ts';
import { useExpressionValue } from '../../runtime/hooks/use_expression_value.ts';
import { useMemo } from '../../runtime/hooks/use_memo.ts';
import { rowLinkNodes } from './link/row_link_nodes.ts';
import { useTriggerableSelection, type TriggerableSelection } from './use_triggerable_detail.ts';

/** The two halves of a {@link RowTrigger}. A `peek` has both. */
export interface RowTriggerParts {
  click: Triggerable | undefined;
  link: RowLinkTarget | undefined;
}

const NO_ROW_TRIGGER: RowTriggerParts = { click: undefined, link: undefined };

function rowTriggerParts(trigger: RowTrigger | undefined): RowTriggerParts {
  if (trigger === undefined) {
    return NO_ROW_TRIGGER;
  }
  const variant = fromExternalVariant(trigger);
  switch (variant.type) {
    case 'click':
      return { click: variant.value, link: undefined };
    case 'link':
      return { click: undefined, link: variant.value };
    case 'peek':
      return variant.value;
  }
}

/**
 * Resolves a row trigger in the block's context and returns its `click` and
 * `link` arms. Both are `undefined` when no trigger is set or its expression
 * is pending.
 */
export function useRowTrigger(trigger: ExpressibleRowTrigger | undefined): RowTriggerParts {
  const resolved = useAsyncValue(useExpressionValue<RowTrigger>(trigger));
  return useMemo(() => rowTriggerParts(resolved), [resolved]);
}

/** Link configuration for a row interaction. */
export interface RowInteractionLink {
  /** Link target, or `undefined` when the block has no link. */
  target: RowLinkTarget | undefined;
  /** Rows used to resolve the link target. */
  rows: readonly Record<string, unknown>[];
  /** Accessible name used when the link has no `label`. */
  defaultLabel: ExpressibleString;
  /** Text size of a label the host shows. Absent for a link stretched over its row, whose label is hidden. */
  labelSize?: Size;
}

/** Empty row list for a row interaction without a link. */
export const NO_ROWS: readonly Record<string, unknown>[] = [];

/** The link configuration of a block that has no link slot. */
export const NO_ROW_LINK: RowInteractionLink = {
  target: undefined,
  rows: NO_ROWS,
  defaultLabel: '',
};

/** Selection state and resolved links for a row interaction. */
export interface RowInteraction<T> extends TriggerableSelection<T> {
  /** One resolved `@element/link` anchor per row, or `null` without a link. */
  links: Node[] | null;
}

/**
 * Resolves row links and manages triggerable selection for row-based blocks.
 * A `peek` supplies both a triggerable and a link target. Use
 * {@link useRowInteractionById} when marks identify rows by ID.
 */
export function useRowInteraction<T>(options: {
  click: Triggerable | undefined;
  link: RowInteractionLink;
  rowOf: (selection: T) => Record<string, unknown>;
  /** See the `sample` parameter of {@link useTriggerableSelection}. */
  sample: (() => T | null) | null;
}): RowInteraction<T> {
  const { click, link, rowOf, sample } = options;
  const selection = useTriggerableSelection<T>(click, rowOf, sample, 'notify');
  const { target, rows, defaultLabel, labelSize } = link;
  const links = useMemo(
    () => (target === undefined ? null : rowLinkNodes(target, rows, defaultLabel, labelSize)),
    [target, rows, defaultLabel, labelSize],
  );
  return { ...selection, links };
}

/** Activation and link handlers for a block whose marks identify rows by ID. */
export interface RowInteractionById {
  /** Activate the triggerable for the datum with this id. */
  onActivate?: (id: string) => void;
  /** ARIA `aria-haspopup` the activator should advertise. */
  ariaHasPopup?: TriggerableAriaHasPopup;
  /** See {@link TriggerableSelection.detail}. */
  detail: Node | null;
  /** See {@link RowInteraction.links}. */
  links: Node[] | null;
}

const selectionRow = (selection: { row: Record<string, unknown> }) => selection.row;

/** Resolves row interactions for marks that identify rows by ID. */
export function useRowInteractionById(options: {
  click: Triggerable | undefined;
  link: RowInteractionLink;
  rowById: (id: string) => Record<string, unknown> | undefined;
  /** The id a headless render activates, or `undefined` when there is no datum. */
  sampleId: () => string | undefined;
}): RowInteractionById {
  const { click, link, rowById, sampleId } = options;
  const sample = useMemo(
    () => () => {
      const id = sampleId();
      const row = id === undefined ? undefined : rowById(id);
      return row === undefined ? null : { row };
    },
    [sampleId, rowById],
  );
  const {
    onActivate: activateSelection,
    ariaHasPopup,
    detail,
    links,
  } = useRowInteraction<{ row: Record<string, unknown> }>({
    click,
    link,
    rowOf: selectionRow,
    sample,
  });

  const onActivate = useMemo(
    () =>
      activateSelection
        ? (id: string) => {
            const row = rowById(id);
            if (!row) {
              return;
            }
            activateSelection({ row });
          }
        : undefined,
    [activateSelection, rowById],
  );

  return { onActivate, ariaHasPopup, detail, links };
}
