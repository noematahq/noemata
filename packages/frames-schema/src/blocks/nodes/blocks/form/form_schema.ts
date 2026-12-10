import type { Schema } from '@noemata/tinyschema';
import { ts } from '@noemata/tinyschema';
import { formConfigureSchema, type FormConfigure } from '../../../../forms/form_definition.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { Expressible, ExpressibleString, ExpressibleUnknown } from '../../expressible.ts';
import {
  asExpressibleSchema,
  expressibleStringSchema,
  expressibleUnknownSchema,
} from '../../expressible.ts';
import { triggerableSchema, type Triggerable } from '../../triggerable.ts';
import { blockSchema, type Block } from '../index.ts';
import {
  blockStepSchema,
  stepHeaderFields,
  type BlockStep,
  type BlockStepOwnProps,
} from '../steps/steps_schema.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/** Field values by field key. */
export type FormValues = Record<string, unknown>;

/** Props of a {@link BlockFormSubmitStep} without its child block. */
export interface BlockFormSubmitStepOwnProps extends Pick<
  BlockStepOwnProps,
  'title' | 'description'
> {
  /**
   * Runs with the field values bound as `values` when the step's button is
   * pressed. The button stays busy until an action settles. An action success
   * renders `success`; an action failure follows the same field mapping as a
   * failed `check`.
   */
  submit: Triggerable;
  /** Label of the step's button. Defaults to `Submit`. */
  submit_title?: ExpressibleString;
  /**
   * Evaluates with field values bound as `values` when the step opens. The
   * child block reads the result as `check`. The submit button stays disabled
   * until the expression and the work it started finish without failing, so a
   * command check enables it once the command finishes. A failure message
   * replaces the child block.
   */
  check?: ExpressibleUnknown;
  /**
   * Renders after an action `submit` succeeds. The block receives the field
   * values as `values` and the action output as `run`. Without `success`, the
   * form is enabled again after the action succeeds.
   */
  success?: Block;
}

/**
 * A final wizard step opened before the form runs its submit triggerable. The
 * child block, `submit`, and `check` receive field values as `values`.
 */
export type BlockFormSubmitStep = {
  step: WithBlock<BlockFormSubmitStepOwnProps, Block>;
};

/** Props of `@block/form` without the child block. */
export interface BlockFormOwnProps {
  /** Form fields from an inline configuration, a template's `configure`, or `@expr/from_templates`. */
  form: Expressible<FormConfigure>;
  /** Initial field values by key; values of `params.*` fields are nested under `params`. */
  values?: Expressible<FormValues>;
  /**
   * Runs on valid submit with field values bound as `values`; the form stays
   * disabled until it settles. `step` shows a final wizard step instead.
   */
  submit: Triggerable | BlockFormSubmitStep;
  /** Label of the submit button. Defaults to `Next` for a `step` submit and `Submit` otherwise. */
  submit_title?: ExpressibleString;
  /**
   * Steps finished before the form, such as on an earlier page, shown as done
   * above a wizard's steps. Each step's child block is its summary.
   */
  completed_steps?: BlockStep[];
}

/** Props for `@block/form`; its child and preview blocks render in a context with writable slots for each field key. */
export type BlockFormProps = BlockFormOwnProps | WithBlock<BlockFormOwnProps, Block>;

const expressibleFormConfigureSchema: Schema<Expressible<FormConfigure>> = asExpressibleSchema(
  'ExpressibleFormConfigure',
  ts.lazy(() => formConfigureSchema),
);

const expressibleFormValuesSchema: Schema<Expressible<FormValues>> = asExpressibleSchema(
  'ExpressibleFormValues',
  ts.raw<FormValues>({ type: 'object', properties: {} }),
);

const submitStepSchema = ts.exact<BlockFormSubmitStep>()(
  blocksDocument.def(
    'BlockFormSubmitStep',
    ts.robject({
      step: withBlockSchema(
        'BlockFormSubmitStepProps',
        ts.object(
          {
            ...stepHeaderFields,
            submit: ts.lazy(() => triggerableSchema),
            submit_title: expressibleStringSchema,
            check: expressibleUnknownSchema,
            success: ts.lazy(() => blockSchema),
          },
          { required: ['title', 'submit'] },
        ),
        ts.lazy(() => blockSchema),
      ),
    }),
  ),
);

const ownFields = {
  form: expressibleFormConfigureSchema,
  values: expressibleFormValuesSchema,
  submit: ts.oneOf([submitStepSchema, ts.lazy(() => triggerableSchema)]),
  submit_title: expressibleStringSchema,
  completed_steps: ts.array(blockStepSchema),
};

const required = ['form', 'submit'] as const;

const blockFormPropsSchema: Schema<BlockFormProps> = blocksDocument.def(
  'BlockFormProps',
  ts.oneOf([
    ts.exact<BlockFormOwnProps>()(
      ts.object(ownFields, { required: [...required], additionalProperties: false }),
    ),
    withBlockSchema(
      'BlockFormWithBlockProps',
      ts.exact<BlockFormOwnProps>()(ts.object(ownFields, { required: [...required] })),
      ts.lazy(() => blockSchema),
    ),
  ]),
);

export type BlockForm = {
  '@block/form': BlockFormProps;
};

export const blockFormSchema = ts.exact<BlockForm>()(
  blocksDocument.def('BlockForm', ts.robject({ '@block/form': blockFormPropsSchema })),
);
