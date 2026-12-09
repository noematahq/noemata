import { ts } from '@noemata/tinyschema';
import type { Schema } from '@noemata/tinyschema';
import type { ExpressibleNumber } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import { expressibleNumberSchema } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import { blockSchema } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { LinkTarget } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { linkTargetSchema } from '@noemata/frames-schema/blocks/nodes/blocks/link/link_schema.ts';
import { blocksDocument } from '../../../../schema_documents.ts';
import type { WithBlock } from '../with_block.ts';
import { withBlockSchema } from '../with_block.ts';

/** Props of a {@link BlockStep} without its child block. */
export interface BlockStepOwnProps {
  title: string;
  /** Shown under the title while the step is current or upcoming. */
  description?: string;
  /** The target that the pencil button beside the title of a done step opens. */
  edit?: LinkTarget;
}

/**
 * One step of a stepper. Its child block is the step's content while the step
 * is current, and its summary once the step is done.
 */
export type BlockStep = BlockStepOwnProps | WithBlock<BlockStepOwnProps, Block>;

/** Props for `@block/steps`. */
export interface BlockStepsProps {
  /** Index of the current step. Steps before it are done, and steps after it are upcoming. */
  current: ExpressibleNumber;
  steps: BlockStep[];
}

export type BlockSteps = {
  '@block/steps': BlockStepsProps;
};

/** The title and description fields of a step. */
export const stepHeaderFields: { title: Schema<string>; description: Schema<string> } = {
  title: ts.string(),
  description: ts.string(),
};

const stepOwnFields = {
  ...stepHeaderFields,
  edit: linkTargetSchema,
};

export const blockStepSchema = ts.exact<BlockStep>()(
  blocksDocument.def(
    'BlockStep',
    ts.oneOf([
      ts.exact<BlockStepOwnProps>()(
        ts.object(stepOwnFields, { required: ['title'], additionalProperties: false }),
      ),
      withBlockSchema(
        'BlockStepWithBlock',
        ts.exact<BlockStepOwnProps>()(ts.object(stepOwnFields, { required: ['title'] })),
        ts.lazy(() => blockSchema),
      ),
    ]),
  ),
);

const blockStepsPropsSchema = ts.exact<BlockStepsProps>()(
  blocksDocument.def(
    'BlockStepsProps',
    ts.object(
      { current: expressibleNumberSchema, steps: ts.array(blockStepSchema) },
      { required: ['current', 'steps'], additionalProperties: false },
    ),
  ),
);

export const blockStepsSchema = ts.exact<BlockSteps>()(
  blocksDocument.def('BlockSteps', ts.robject({ '@block/steps': blockStepsPropsSchema })),
);
