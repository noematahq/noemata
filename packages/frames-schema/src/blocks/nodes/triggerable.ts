import { ts } from '@noemata/tinyschema';
import type { Keys } from '@noemata/std-types/keys.ts';
import type { BlockDrawerTriggerable } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { blockDrawerTriggerableSchema } from '@noemata/frames-schema/blocks/nodes/blocks/drawer/drawer_schema.ts';
import { blocksDocument } from '../../schema_documents.ts';
import { expressionSchema, type Expression } from './expressions/index.ts';

/**
 * The value an activator opens or evaluates when activated: a surface or an
 * expression to evaluate once.
 *
 * A surface such as `@block/drawer` receives the activator's open state.
 * An expression runs in the activator's context with the activation's values
 * in scope. The activator remains busy until evaluation settles. Another
 * activation while it runs cancels the evaluation and starts one with the new
 * values. The host notifier receives evaluation failures.
 */
export type Triggerable = BlockDrawerTriggerable | Expression;

export const triggerableSchema = ts.exact<Triggerable>()(
  blocksDocument.def(
    'Triggerable',
    ts.oneOf([blockDrawerTriggerableSchema, ts.lazy(() => expressionSchema)]),
  ),
);

/** The two arms of a {@link Triggerable}. */
export type TriggerableArm = { surface: BlockDrawerTriggerable } | { action: Expression };

export function triggerableArm(triggerable: Triggerable): TriggerableArm {
  return '@block/drawer' in triggerable ? { surface: triggerable } : { action: triggerable };
}

/** `aria-haspopup` values an activator may advertise for an embedded surface. */
export type TriggerableAriaHasPopup = 'dialog' | 'menu' | 'listbox' | 'tree' | 'grid' | true;

const SURFACE_ARIA_HAS_POPUP: Record<Keys<BlockDrawerTriggerable>, TriggerableAriaHasPopup> = {
  '@block/drawer': 'dialog',
};

/** The `aria-haspopup` value an activator advertises for `arm`; `undefined` for an action. */
export function triggerableAriaHasPopup(arm: TriggerableArm): TriggerableAriaHasPopup | undefined {
  return 'surface' in arm ? SURFACE_ARIA_HAS_POPUP['@block/drawer'] : undefined;
}
