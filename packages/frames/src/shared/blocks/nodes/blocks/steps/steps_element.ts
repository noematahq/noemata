import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';

export type ElementStepState = 'done' | 'current' | 'upcoming';

/** A step without its state. */
export interface ElementStepProps {
  title: string;
  description?: string;
  /** Target opened by the pencil button of a done step, when the `edit` target resolves. */
  edit?: ResolvedLinkTarget;
}

export interface ElementStep extends ElementStepProps {
  state: ElementStepState;
}

type ElementStepsInput = {
  steps: ElementStep[];
  /**
   * The child blocks of the done and current steps, keyed by step index.
   * Upcoming steps leave theirs out, so their blocks don't run before the step
   * is reached. The snapshot holds `null` when none of those steps has a child
   * block.
   */
  children: Record<string, Block> | null;
};

export type ElementSteps = {
  '@element/steps': ElementStepsInput;
};
