import type { TriggerableAriaHasPopup } from '@noemata/frames-schema/blocks/nodes/triggerable.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { StateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import type { ElementOptionItem } from '../option/option_element.ts';
import type { ElementStepProps } from '../steps/steps_element.ts';

/** Options resolved for a select, multiselect, or secret field. */
export interface ElementFormOptions {
  options: ElementOptionItem[];
  /** Whether the options are still resolving. */
  loading: boolean;
  /** Error from resolving the options. */
  error?: Error;
}

/** A field input with its expressions resolved. */
export type ElementFormFieldInput =
  | { text: { placeholder?: string } }
  | { number: { minimum?: number; maximum?: number; integer: boolean } }
  | { date: Record<string, never> }
  | { duration: Record<string, never> }
  | { select: ElementFormOptions }
  | { multiselect: ElementFormOptions }
  | { confirm: Record<string, never> }
  /** Declared secrets by workspace path; the value is `{ "@expr/secret": path }`. */
  | { secret: ElementFormOptions & { creation: ElementSecretCreation } };

/** Creates a secret declaration and selects its path. */
export interface ElementSecretCreation {
  /**
   * Runs `secret/create` at `path`, using `env` for an environment variable
   * or `null` for a managed credential. When `value` is provided, runs
   * `secret/set` after creating the declaration. A path that this field
   * already created runs only `secret/set`. Selects `path` on success.
   */
  create(declaration: { path: string; env: string | null; value: string | null }): void;
  /** Whether a creation runs; the field is disabled while it runs. */
  busy: boolean;
  /** The failure of the last creation, until the next one starts. */
  error?: Error;
}

export interface ElementFormField {
  key: string;
  title: string;
  description?: string;
  /** Heading of the field's group; absent for a field outside a group. */
  group?: string;
  required: boolean;
  input: ElementFormFieldInput;
  value: unknown;
  setValue: StateSetter<unknown>;
  /** Validation message after submit or step advance, or `null` before validation. */
  error: string | null;
}

export interface ElementFormStep {
  title: string;
  description?: string;
  fields: ElementFormField[];
}

/** Step navigation of a wizard form. */
export interface ElementFormWizard {
  /** Index of the step being filled, or the length of `steps` while the submit step shows. */
  active: number;
  /** Whether the submit step's run is in progress. Navigation does nothing until it ends. */
  busy: boolean;
  /** Advances when every active field is valid and shows messages for invalid fields. */
  next(): void;
  back(): void;
  /** Returns to a finished step. */
  edit(step: number): void;
}

/** A submit button and the state of the triggerable it runs. */
export interface ElementFormSubmit {
  title: string;
  /** Runs the submit when every field is valid. */
  onSubmit(): void;
  /** Whether the submit action is running; the form is disabled while it runs. */
  busy: boolean;
  /**
   * Whether the button is disabled. The submit step's button is disabled while
   * its `check` is pending or failed, and the form's button while the submit
   * step's run is in progress.
   */
  disabled: boolean;
  /** `aria-haspopup` value advertised when `submit` opens a surface. */
  ariaHasPopup?: TriggerableAriaHasPopup;
  /** Whether the submit surface is open. */
  ariaExpanded: boolean;
}

type ElementFormInput = {
  /** `null` for a single form without a submit step. */
  wizard: ElementFormWizard | null;
  /** The final step that the submit button opens, or `null` when it runs the submit triggerable. */
  submitStep:
    | (Pick<ElementStepProps, 'title' | 'description'> & {
        submit: ElementFormSubmit;
        /** The message of a failed `check` or `submit` that names no field. */
        error?: string;
      })
    | null;
  /** Steps finished before the form, shown as done above the wizard's steps. */
  completedSteps: ElementStepProps[];
  steps: ElementFormStep[];
  submit: ElementFormSubmit;
  /**
   * The nodes the form renders in its context. The snapshot omits slots
   * without a node, so every slot is optional and steps are keyed by index.
   */
  children?: {
    /** The authored child block, rendered above the fields. */
    block?: Node;
    /** The form's `preview`, rendered beside the fields. */
    preview?: Node;
    /** The submit step's block, with the submitted values bound, while the step shows. */
    submitStep?: Node;
    /** The submit step's `success`, rendered after an action `submit` succeeds with its output bound as `run`. */
    success?: Node;
    /** Each completed step's summary block, keyed by index. */
    completed?: Record<string, Node>;
    /** Each step's `preview` and the `preview` of each of its fields, by field key. */
    steps?: Record<string, { preview?: Node; fields?: Record<string, Node> }>;
    /** The active `submit` surface or action; empty until a submit. */
    detail?: Node[];
  };
};

export type ElementForm = {
  '@element/form': ElementFormInput;
};
