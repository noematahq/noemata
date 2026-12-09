import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import type {
  Expressible,
  ExpressibleString,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  triggerableSchema,
  type Triggerable,
} from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import {
  asExpressibleSchema,
  expressibleBooleanSchema,
  expressibleStringSchema,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { ExpressibleControlVariant } from '../constants.ts';
import { expressibleControlVariantSchema } from '../constants.ts';

/**
 * How the checkbox renders.
 * - `checkbox` — a box with a check mark. The default.
 * - `switch` — a track with a sliding thumb for a two-state setting.
 */
export type CheckboxDisplay = 'checkbox' | 'switch';

const checkboxDisplaySchema = ts.exact<CheckboxDisplay>()(
  blocksDocument.def('CheckboxDisplay', ts.string(['checkbox', 'switch'])),
);

type ExpressibleCheckboxDisplay = Expressible<CheckboxDisplay>;

const expressibleCheckboxDisplaySchema: Schema<ExpressibleCheckboxDisplay> = asExpressibleSchema(
  'ExpressibleCheckboxDisplay',
  checkboxDisplaySchema,
);

/** Props for `@block/checkbox`. */
export type BlockCheckboxInput = {
  title: ExpressibleString;
  /** Bindable checked state. Omitted → local in-memory state. */
  checked?: Expressible<boolean>;
  /**
   * Opens on every toggle with the toggled value bound as `checked` in its
   * context. The control stays interactive when `checked` is read-only. A
   * writable `checked` binding is updated on toggle.
   */
  change?: Triggerable;
  /** Defaults to `checkbox`. */
  display?: ExpressibleCheckboxDisplay;
  /** Defaults to `secondary`. `primary` uses the brand color for the checked control. */
  variant?: ExpressibleControlVariant;
};

const blockCheckboxInputSchema = ts.exact<BlockCheckboxInput>()(
  blocksDocument.def(
    'BlockCheckboxInput',
    ts.object(
      {
        title: expressibleStringSchema,
        checked: expressibleBooleanSchema,
        change: ts.lazy(() => triggerableSchema),
        display: expressibleCheckboxDisplaySchema,
        variant: expressibleControlVariantSchema,
      },
      { required: ['title'], additionalProperties: false },
    ),
  ),
);

export type BlockCheckbox = {
  '@block/checkbox': BlockCheckboxInput;
};

export const blockCheckboxSchema = ts.exact<BlockCheckbox>()(
  blocksDocument.def(
    'BlockCheckbox',
    ts.robject({
      '@block/checkbox': blockCheckboxInputSchema,
    }),
  ),
);
