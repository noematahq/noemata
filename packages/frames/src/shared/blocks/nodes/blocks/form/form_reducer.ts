import { BehaviorSubject, map, of, skip, type Observable, type Subscription } from 'rxjs';
import { ensureError } from '@noemata/std/error.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { expr } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type {
  BlockFormProps,
  FormValues,
} from '@noemata/frames-schema/blocks/nodes/blocks/form/form_schema.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type {
  BlockOptionItem,
  ExpressibleBlockOptionItems,
} from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type { ExpressibleValue } from '@noemata/frames-schema/blocks/nodes/expressible.ts';
import {
  CONFIGURE_STEP,
  FORM_FIELD_KINDS,
  type FormConfigure,
  type FormField,
  type FormFieldKind,
  parameterNameOf,
  type FormStep,
} from '@noemata/frames-schema/forms/form_definition.ts';
import { formFieldValueError } from '@noemata/frames-schema/forms/form_field_errors.ts';
import type { Table } from '@noemata/table/table.ts';
import type { Node } from '@noemata/frames/shared/blocks/nodes/blocks/index.ts';
import type { Context } from '../../../runtime/context/context.ts';
import { BlockSuspendSignal } from '../../../runtime/engine_errors.ts';
import { SuspensionStalledError } from '../../../runtime/suspension_errors.ts';
import { SuspensionRetry } from '../../../runtime/suspension_retry.ts';
import { useAsyncValue } from '../../../runtime/hooks/use_async_value.ts';
import { useCompiler, type CompileFn } from '../../../runtime/hooks/use_compiler.ts';
import { useEffect } from '../../../runtime/hooks/use_effect.ts';
import { useExpressionValue } from '../../../runtime/hooks/use_expression_value.ts';
import { useBranchScope, useKeyedScopes } from '../../../runtime/hooks/use_keyed_scopes.ts';
import { useMemo } from '../../../runtime/hooks/use_memo.ts';
import { useObservable } from '../../../runtime/hooks/use_observable.ts';
import { useRef } from '../../../runtime/hooks/use_ref.ts';
import { createStateSetter, useState, type StateSetter } from '../../../runtime/hooks/use_state.ts';
import { useWithBlock } from '../../../runtime/hooks/use_with_block.ts';
import { elementResult, type Reducer } from '../../../runtime/reducer.ts';
import { abortableShareReplay } from '../../../util/abortable_share_replay.ts';
import { asExpression } from '../../expressible.ts';
import { literalExtend } from '../context/literal_extend.ts';
import { usePublishContext } from '../context/use_extended_values.ts';
import type { ElementOptionItem } from '../option/option_element.ts';
import { resolveOptionItems, type OptionItemsSource } from '../option/resolve_option_items.ts';
import { useSteps } from '../steps/use_steps.ts';
import { type TriggerableSelection, useTriggerableSelection } from '../use_triggerable_detail.ts';
import type {
  ElementForm,
  ElementFormField,
  ElementFormFieldInput,
  ElementFormOptions,
  ElementFormSubmit,
  ElementSecretCreation,
} from './form_element.ts';
import { FormKeyConflictError } from './form_errors.ts';

/** Binds the submitted values as `values` in the `submit` triggerable's context. */
const valuesOf = (values: FormValues) => ({ values });

/**
 * Returns the configured wizard steps, or the single form as one step. The
 * step has no title unless a submit step turns the single form into a wizard.
 */
function stepsOf(form: FormConfigure, submitStep: boolean): FormStep[] {
  return 'wizard' in form
    ? form.wizard.steps
    : [{ title: submitStep ? CONFIGURE_STEP.title : '', fields: form.form.fields }];
}

/** The submit button of `selection`, which runs `onSubmit`. */
function elementSubmitOf(
  title: string,
  selection: TriggerableSelection<FormValues>,
  onSubmit: () => void,
): ElementFormSubmit {
  return {
    title,
    onSubmit,
    busy: selection.busy,
    ...(selection.ariaHasPopup !== undefined && { ariaHasPopup: selection.ariaHasPopup }),
    ariaExpanded: selection.ariaExpanded,
  };
}

/** One field and the step that shows it. */
interface FormSlot {
  step: FormStep;
  field: FormField;
}

/**
 * Returns each field with its step. Throws when fields share a key or when a
 * `params` field conflicts with the object published for `params.*` fields.
 */
function slotsOf(steps: FormStep[]): FormSlot[] {
  const slots = steps.flatMap((step) => step.fields.map((field) => ({ step, field })));
  const keys = new Set<string>();
  for (const { field } of slots) {
    if (keys.has(field.key)) {
      throw new FormKeyConflictError(field.key);
    }
    keys.add(field.key);
  }
  if (keys.has(PARAMS_KEY) && [...keys].some((key) => parameterNameOf(key) !== null)) {
    throw new FormKeyConflictError(PARAMS_KEY);
  }
  return slots;
}

/** Context and submission key for the values of `params.*` fields. */
const PARAMS_KEY = 'params';

/** Returns the seed for `field`, reading `params.*` fields from `values.params`. */
function seededValue(field: FormField, values: FormValues | undefined): unknown {
  const name = parameterNameOf(field.key);
  if (name === null) {
    return values?.[field.key];
  }
  const params = values?.[PARAMS_KEY];
  return isPlainObject(params) ? params[name] : undefined;
}

/** Returns the initial empty value for a field before its default resolves. */
function emptyOf(field: FormField): unknown {
  if ('number' in field || 'secret' in field) {
    return undefined;
  }
  if ('multiselect' in field) {
    return [];
  }
  if ('confirm' in field) {
    return false;
  }
  return '';
}

/** Returns the field's entry in `values`, or its kind's empty value. */
function seedOf(field: FormField, values: FormValues | undefined): unknown {
  const seeded = seededValue(field, values);
  return seeded === undefined ? emptyOf(field) : seeded;
}

/** Returns the authored `default` of `field`, or `undefined` when it has none. */
function defaultOf(field: FormField): ExpressibleValue<unknown> | undefined {
  if ('text' in field) {
    return field.text.default;
  }
  if ('number' in field) {
    return field.number.default;
  }
  if ('date' in field) {
    return field.date.default;
  }
  if ('duration' in field) {
    return field.duration.default;
  }
  if ('select' in field) {
    return field.select.default;
  }
  if ('multiselect' in field) {
    return field.multiselect.default;
  }
  if ('confirm' in field) {
    return field.confirm.default;
  }
  return undefined;
}

/** Whether two field values are equal; arrays and objects compare by content. */
function sameValue(a: unknown, b: unknown): boolean {
  return (
    Object.is(a, b) ||
    (typeof a === 'object' && typeof b === 'object' && JSON.stringify(a) === JSON.stringify(b))
  );
}

/** Whether an optional field's unset value should be omitted from submission. */
function isUnset(field: FormField, value: unknown): boolean {
  return (
    field.required !== true &&
    (value === undefined || value === '' || (Array.isArray(value) && value.length === 0))
  );
}

/**
 * Returns the submitted values: unset optional fields are left out, and the
 * values of `params.*` fields form an object under `params`.
 */
function submittedValues(states: readonly FieldState[]): FormValues {
  const values: FormValues = {};
  for (const { field, subject } of states) {
    const value = subject.value;
    if (isUnset(field, value)) {
      continue;
    }
    const name = parameterNameOf(field.key);
    if (name === null) {
      values[field.key] = value;
    } else {
      const params = (values[PARAMS_KEY] ??= {}) as Record<string, unknown>;
      params[name] = value;
    }
  }
  return values;
}

/**
 * Publishes each field subject under its key. Also publishes `params` as an
 * object of `params.*` fields for `{{params.<name>}}` and `@expr/get` paths.
 */
function formExtend(
  slots: readonly FormSlot[],
  subjects: readonly BehaviorSubject<unknown>[],
): ContextExtend {
  const extend: ContextExtend = Object.fromEntries(
    slots.map(({ field }, index) => [field.key, asExpression(subjects[index])]),
  );
  const params = slots.flatMap(({ field }) => {
    const name = parameterNameOf(field.key);
    return name === null
      ? []
      : [expr('@expr/object', { key: name, value: expr('@expr/get_context', field.key) })];
  });
  if (params.length > 0) {
    extend[PARAMS_KEY] = expr('@expr/spread', params);
  }
  return extend;
}

/** Returns the field kind used to select its input hook branch. */
function kindOf(field: FormField): FormFieldKind {
  return FORM_FIELD_KINDS.find((kind) => kind in field)!;
}

/** Marks "no failure" so a thrown `undefined` is not mistaken for success. */
const NO_FAILURE = Symbol('no failure');

/** Resolves the workspace's declared secrets for use as field options. */
const secretOptions = expr('@expr/from_secrets', {});

/** One field's slot, resolved input, and current value. */
interface FieldState {
  slot: FormSlot;
  field: FormField;
  subject: BehaviorSubject<unknown>;
  value: unknown;
  setValue: StateSetter<unknown>;
  input: ElementFormFieldInput;
}

/** Returns the resolved options of a field input, or an empty list for other kinds. */
function optionsOf(input: ElementFormFieldInput): ElementOptionItem[] {
  if ('select' in input) {
    return input.select.options;
  }
  if ('multiselect' in input) {
    return input.multiselect.options;
  }
  if ('secret' in input) {
    return input.secret.options;
  }
  return [];
}

/**
 * Resolves option items and reports pending or rejected states without
 * suspending the form.
 */
function useResolvedOptions(
  compile: CompileFn,
  context: Context,
  source$: Observable<OptionItemsSource>,
): ElementFormOptions {
  const resolved$ = useMemo(
    () => resolveOptionItems(compile, context, source$).pipe(abortableShareReplay()),
    [compile, context, source$],
  );
  const options = useObservable(resolved$);
  return {
    options: options.state === 'resolved' ? options.value : [],
    loading: options.state === 'pending',
    ...(options.state === 'rejected' && { error: ensureError(options.error) }),
  };
}

/**
 * A requested secret declaration. `attempt` distinguishes repeated requests
 * for the same path; `stage` is the command that runs, and a `set` stage
 * carries the value that `create` was given.
 */
type SecretCreationRequest = { path: string; attempt: number } & (
  { stage: 'create'; env: string | null; value: string | null } | { stage: 'set'; value: string }
);

/** The `@expr/command` input of a request's current stage. */
function secretCommandOf(request: SecretCreationRequest) {
  return request.stage === 'create'
    ? expr('@expr/command', {
        'secret/create': {
          path: request.path,
          ...(request.env !== null && { env: request.env }),
        },
      })
    : expr('@expr/command', { 'secret/set': { path: request.path, value: request.value } });
}

/**
 * Runs `secret/create` for a requested declaration, then `secret/set` when
 * the request carries a value, and sets the field to the created path through
 * `select`. A path created earlier in the form skips `secret/create`, so a
 * failed `secret/set` can be retried. Created paths appear in the field before
 * the catalog lists them.
 */
function useSecretCreation(
  compile: CompileFn,
  context: Context,
  select: (path: string) => void,
): { creation: ElementSecretCreation; created: string[] } {
  const [request, setRequest] = useState<SecretCreationRequest | null>(null);
  const [created, setCreated] = useState<string[]>([]);
  const [lastError, setLastError] = useState<Error | null>(null);
  const attempts = useRef(0);
  const keys = request === null ? [] : [`${request.attempt}:${request.stage}`];
  const scopes = useKeyedScopes(keys);
  const run =
    request === null
      ? null
      : scopes.run(keys[0]!, () => {
          const { table$, failure } = useMemo((): {
            table$: Observable<Table>;
            failure: unknown;
          } => {
            try {
              return {
                table$: compile<Table>(secretCommandOf(request), context),
                failure: NO_FAILURE,
              };
            } catch (error) {
              return { table$: of<Table>(), failure: error };
            }
          }, [request, compile, context]);
          const result = useObservable(table$);
          const error = result.state === 'rejected' ? result.error : failure;
          const done =
            result.state === 'resolved' &&
            result.value.toRecords().some((row) => row['Kind'] === 'outcome');
          return { error: error === NO_FAILURE ? null : ensureError(error), done };
        });
  const done = run?.done === true;
  const error = run?.error ?? null;
  useEffect(() => {
    if (request === null) {
      return;
    }
    if (done) {
      if (request.stage === 'create') {
        setCreated((paths) => [...paths, request.path]);
      }
      if (request.stage === 'create' && request.value !== null) {
        setRequest({
          path: request.path,
          attempt: request.attempt,
          stage: 'set',
          value: request.value,
        });
      } else {
        select(request.path);
        setRequest(null);
      }
    } else if (error !== null) {
      setLastError(error);
      setRequest(null);
    }
  }, [request, done, error, select]);
  return {
    creation: {
      create: ({ path, env, value }) => {
        setLastError(null);
        attempts.current += 1;
        const attempt = attempts.current;
        // A declaration created earlier in this form only needs `secret/set`.
        if (!created.includes(path)) {
          setRequest({ path, env, value, attempt, stage: 'create' });
        } else if (value !== null) {
          setRequest({ path, attempt, stage: 'set', value });
        } else {
          select(path);
        }
      },
      busy: request !== null,
      ...(lastError !== null && { error: lastError }),
    },
    created,
  };
}

/** Resolves the input for `field` using a hook branch selected by its kind. */
function useFieldInput(
  field: FormField,
  compile: CompileFn,
  context: Context,
  setValue: StateSetter<unknown>,
): ElementFormFieldInput {
  return useBranchScope(kindOf(field)).run((): ElementFormFieldInput => {
    if ('select' in field || 'multiselect' in field) {
      const authored: ExpressibleBlockOptionItems =
        'select' in field ? field.select.options : field.multiselect.options;
      const source$ = useMemo(
        () => compile<OptionItemsSource>('options', authored, context),
        [authored, compile, context],
      );
      const options = useResolvedOptions(compile, context, source$);
      return 'select' in field ? { select: options } : { multiselect: options };
    }
    if ('secret' in field) {
      const select = useMemo(
        () => (path: string) => setValue({ '@expr/secret': path }),
        [setValue],
      );
      const { creation, created } = useSecretCreation(compile, context, select);
      const items$ = useMemo(
        () =>
          compile<Table>('secrets', secretOptions, context).pipe(
            map((table): BlockOptionItem[] => {
              const listed = table.toRecords().map((row) => String(row['Path']));
              return [...new Set([...listed, ...created])].map((value) => ({ value }));
            }),
          ),
        [compile, context, created],
      );
      return { secret: { ...useResolvedOptions(compile, context, items$), creation } };
    }
    if ('text' in field) {
      return {
        text: {
          ...(field.text.placeholder !== undefined && { placeholder: field.text.placeholder }),
        },
      };
    }
    if ('number' in field) {
      const { minimum, maximum, integer } = field.number;
      return {
        number: {
          ...(minimum !== undefined && { minimum }),
          ...(maximum !== undefined && { maximum }),
          integer: integer === true,
        },
      };
    }
    if ('date' in field) {
      return { date: {} };
    }
    if ('duration' in field) {
      return { duration: {} };
    }
    return { confirm: {} };
  });
}

/**
 * Seeds the field subject from `values` or the kind's empty value. Without a
 * seed, the field follows its default until the first external write. That
 * write unsubscribes the default. A changed definition or seed resets the
 * field and starts its default subscription again.
 *
 * Starts subscriptions before field values are read so defaults can respond
 * to synchronous resets of sibling fields.
 */
function useFieldBinding(
  field: FormField,
  subject: BehaviorSubject<unknown>,
  context: Context,
  values: FormValues | undefined,
): void {
  const seeded = seededValue(field, values);
  const definition = JSON.stringify({ field, seeded });
  const compile = useCompiler();
  const default$ = useMemo((): Observable<unknown> | null => {
    const expression = defaultOf(field);
    return seeded === undefined && expression !== undefined
      ? compile('default', expression, context)
      : null;
  }, [definition, compile, context]);
  const failure = useRef<unknown>(NO_FAILURE);
  const [, invalidate] = useState(0);
  useEffect(() => {
    failure.current = NO_FAILURE;
    subject.next(seeded === undefined ? emptyOf(field) : seeded);
    if (default$ === null) {
      return;
    }
    // The first external write unsubscribes the default and blocks a pending
    // resubscription after suspension.
    let active = true;
    let own = false;
    let defaults: Subscription | undefined;
    const edits = subject.pipe(skip(1)).subscribe(() => {
      if (!own) {
        active = false;
        defaults?.unsubscribe();
        edits.unsubscribe();
      }
    });
    // Retry a suspended default when its promise settles or its `retry$` emits.
    const retry = new SuspensionRetry();
    const fail = (error: unknown): void => {
      failure.current = error;
      invalidate((count) => count + 1);
    };
    const subscribe = (): void => {
      if (!active) {
        return;
      }
      defaults = default$.subscribe({
        next(value) {
          retry.progressed();
          if (sameValue(subject.value, value)) {
            return;
          }
          own = true;
          subject.next(value);
          own = false;
        },
        error(error) {
          if (!BlockSuspendSignal.is(error)) {
            fail(error);
          } else if (retry.schedule(error, subscribe) === 'stalled') {
            fail(new SuspensionStalledError());
          }
        },
      });
    };
    subscribe();
    return () => {
      active = false;
      retry.cancel();
      edits.unsubscribe();
      defaults?.unsubscribe();
    };
  }, [subject, definition, default$]);
  if (failure.current !== NO_FAILURE) {
    throw failure.current;
  }
}

/** Reads the field's subject and resolves its input. */
function useFieldState(
  slot: FormSlot,
  subject: BehaviorSubject<unknown>,
  context: Context,
): FieldState {
  const { field } = slot;
  const compile = useCompiler();
  const value = useAsyncValue(useObservable(subject));
  const setValue = useMemo(
    () =>
      createStateSetter<unknown>(
        () => subject.value,
        (next) => subject.next(next),
      ),
    [subject],
  );
  const input = useFieldInput(field, compile, context, setValue);
  return { slot, field, subject, value, setValue, input };
}

/** The message for a field's current value, read from its slot. */
function errorOf(state: FieldState): string | null {
  return formFieldValueError(state.field, state.subject.value, optionsOf(state.input));
}

/**
 * Publishes a writable context slot for each field and renders the child block
 * and previews in that context. Submits values only when every field is valid.
 * A wizard advances only when the current step is valid. Validation messages
 * appear after submit or the first attempt to advance a step.
 */
const reducer: Reducer<BlockFormProps> = {
  reduce(props) {
    // A `step` submit opens a final step; any other submit is the triggerable to run.
    const [submitStep, submitTriggerable] =
      'step' in props.submit ? [props.submit.step, undefined] : [null, props.submit];
    const [form, values, submitTitle, stepSubmitTitle] = useAsyncValue([
      useExpressionValue<FormConfigure>(props.form),
      useExpressionValue<FormValues>(props.values),
      useExpressionValue<string>(props.submit_title),
      useExpressionValue<string>(submitStep?.submit_title),
    ]);
    const child: Node | null = useWithBlock(props);
    const submitStepChild = useWithBlock(submitStep ?? undefined);
    const steps = useMemo(() => stepsOf(form, submitStep !== null), [form, submitStep]);
    const slots = useMemo(() => slotsOf(steps), [steps]);
    const keys = slots.map((slot) => slot.field.key);
    // Create subjects, start their bindings, then read values so defaults can
    // observe synchronous changes from sibling field resets.
    const subjectScopes = useKeyedScopes(keys);
    const subjects = slots.map(({ field }) =>
      subjectScopes.run(field.key, () =>
        // Keep one subject per live key; the binding writes later seed changes.
        useMemo(() => new BehaviorSubject<unknown>(seedOf(field, values)), []),
      ),
    );
    const extend = useMemo(() => formExtend(slots, subjects), [slots, ...subjects]);
    const context = usePublishContext(extend);
    const bindingScopes = useKeyedScopes(keys);
    slots.forEach(({ field }, index) => {
      bindingScopes.run(field.key, () => useFieldBinding(field, subjects[index]!, context, values));
    });
    const stateScopes = useKeyedScopes(keys);
    const states = slots.map((slot, index) =>
      stateScopes.run(slot.field.key, () => useFieldState(slot, subjects[index]!, context)),
    );
    const stepStates = steps.map((step) => states.filter((state) => state.slot.step === step));

    const wizard = 'wizard' in form || submitStep !== null;
    const [activeStep, setActiveStep] = useState(0);
    // A submit step sits after the field steps, at index `steps.length`.
    const active = Math.min(activeStep, submitStep === null ? steps.length - 1 : steps.length);
    // The values bound in the submit step, captured when the step opens.
    const [stepValues, setStepValues] = useState<FormValues | null>(null);
    // Show messages after a step's first advance attempt or after submit.
    const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
    const stepValid = (index: number) =>
      stepStates[index]!.every((state) => errorOf(state) === null);

    // A submit carries the values the user typed, so there is no
    // representative selection for a headless render to activate.
    const selection = useTriggerableSelection<FormValues>(submitTriggerable, valuesOf, null);
    const onSubmit = () => {
      setChecked(new Set(steps.keys()));
      if (!steps.every((_, index) => stepValid(index))) {
        return;
      }
      if (submitStep === null) {
        selection.onActivate?.(submittedValues(states));
      } else {
        setStepValues(submittedValues(states));
        setActiveStep(steps.length);
      }
    };
    const submitStepNode = useMemo(
      (): Block | null =>
        submitStepChild === null || stepValues === null
          ? null
          : {
              '@block/context': {
                extend: literalExtend(valuesOf(stepValues)),
                block: submitStepChild,
              },
            },
      [submitStepChild, stepValues],
    );
    const stepSelection = useTriggerableSelection<FormValues>(submitStep?.submit, valuesOf, null);
    const next = () => {
      setChecked((shown) => new Set([...shown, active]));
      if (stepValid(active)) {
        setActiveStep(Math.min(active + 1, steps.length - 1));
      }
    };

    const formPreview = 'wizard' in form ? form.wizard.preview : form.form.preview;
    const completedSteps = useMemo(() => props.completed_steps ?? [], [props.completed_steps]);
    const completed = useSteps(completedSteps);
    const element: ElementForm = {
      '@element/form': {
        wizard: wizard
          ? {
              active,
              next,
              back: () => setActiveStep(Math.max(active - 1, 0)),
              edit: (step) => setActiveStep(Math.min(step, active)),
            }
          : null,
        submitStep:
          submitStep === null
            ? null
            : {
                title: submitStep.title,
                ...(submitStep.description !== undefined && {
                  description: submitStep.description,
                }),
                submit: elementSubmitOf(stepSubmitTitle ?? 'Submit', stepSelection, () => {
                  if (stepValues !== null) {
                    stepSelection.onActivate?.(stepValues);
                  }
                }),
              },
        completedSteps: completed.steps,
        steps: steps.map((step, index) => ({
          title: step.title,
          ...(step.description !== undefined && { description: step.description }),
          fields: stepStates[index]!.map((state): ElementFormField => {
            const { field } = state;
            return {
              key: field.key,
              title: field.title ?? field.key,
              ...(field.description !== undefined && { description: field.description }),
              ...(field.group !== undefined && { group: field.group }),
              required: field.required === true,
              input: state.input,
              value: state.value,
              setValue: state.setValue,
              error: checked.has(index) ? errorOf(state) : null,
            };
          }),
        })),
        submit: elementSubmitOf(
          submitTitle ?? (submitStep === null ? 'Submit' : 'Next'),
          selection,
          onSubmit,
        ),
        children: {
          ...(child !== null && { block: child }),
          ...(formPreview !== undefined && { preview: formPreview }),
          completed: completed.children,
          ...(submitStepNode !== null && active === steps.length && { submitStep: submitStepNode }),
          steps: Object.fromEntries(
            steps.map((step, index) => [
              String(index),
              {
                ...(step.preview !== undefined && { preview: step.preview }),
                fields: Object.fromEntries(
                  step.fields.flatMap((field) =>
                    field.preview === undefined ? [] : [[field.key, field.preview]],
                  ),
                ),
              },
            ]),
          ),
          detail: [...selection.children, ...stepSelection.children],
        },
      },
    };
    return elementResult(element, context);
  },
};

export default reducer;
