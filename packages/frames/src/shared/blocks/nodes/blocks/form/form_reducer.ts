import { BehaviorSubject, map, of, skip, tap, type Observable, type Subscription } from 'rxjs';
import { ensureError, someError } from '@noemata/std/error.ts';
import { isPlainObject } from '@noemata/std/is_plain_object.ts';
import { expr, isExpression } from '@noemata/frames-schema/blocks/expression.ts';
import type { ContextExtend } from '@noemata/frames-schema/blocks/nodes/blocks/context/context_extend_schema.ts';
import type {
  BlockFormProps,
  FormValues,
} from '@noemata/frames-schema/blocks/nodes/blocks/form/form_schema.ts';
import type { Block } from '@noemata/frames-schema/blocks/nodes/blocks/index.ts';
import type { Expression } from '@noemata/frames-schema/blocks/nodes/expressions/index.ts';
import type {
  BlockOptionItem,
  ExpressibleBlockOptionItems,
} from '@noemata/frames-schema/blocks/nodes/blocks/option/option_schema.ts';
import type {
  ExpressibleUnknown,
  ExpressibleValue,
} from '@noemata/frames-schema/blocks/nodes/expressible.ts';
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
import { type ActionActivation, useActionRun } from '../action/use_action_run.ts';
import { useSteps } from '../steps/use_steps.ts';
import { type TriggerableSelection, useTriggerableSelection } from '../use_triggerable_detail.ts';
import { CommandFailedError } from '../../expressions/command/command_errors.ts';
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
  disabled: boolean,
): ElementFormSubmit {
  return {
    title,
    onSubmit,
    busy: selection.busy,
    disabled,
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
 * for the same path. `create` is `false` for a path that this field already
 * created, which runs only `secret/set`.
 */
interface SecretCreationRequest {
  path: string;
  env: string | null;
  value: string | null;
  create: boolean;
  attempt: number;
}

/** The state of one command of a secret creation. */
interface SecretCommandRun {
  done: boolean;
  error: Error | null;
}

const SKIPPED_RUN: SecretCommandRun = { done: true, error: null };
const WAITING_RUN: SecretCommandRun = { done: false, error: null };

/**
 * Runs `command` and calls `onDone` when its outcome row arrives. A `null`
 * command is already done.
 */
function useSecretCommand(
  key: string,
  command: Expression | null,
  context: Context,
  onDone: (() => void) | null,
): SecretCommandRun {
  const compile = useCompiler();
  const { table$, failure } = useMemo((): { table$: Observable<Table>; failure: unknown } => {
    if (command === null) {
      return { table$: of<Table>(), failure: NO_FAILURE };
    }
    try {
      return {
        table$: compile<Table>(key, command, context).pipe(
          tap((table) => {
            if (onDone !== null && isOutcome(table)) {
              onDone();
            }
          }),
        ),
        failure: NO_FAILURE,
      };
    } catch (error) {
      return { table$: of<Table>(), failure: error };
    }
  }, [key, command, compile, context, onDone]);
  const result = useObservable(table$);
  if (command === null) {
    return SKIPPED_RUN;
  }
  const error = result.state === 'rejected' ? result.error : failure;
  if (error !== NO_FAILURE) {
    return { done: false, error: ensureError(error) };
  }
  return result.state === 'resolved' && isOutcome(result.value) ? SKIPPED_RUN : WAITING_RUN;
}

/** Whether a command run table holds the outcome row. */
function isOutcome(table: Table): boolean {
  return table.toRecords().some((row) => row['Kind'] === 'outcome');
}

/**
 * Creates a secret declaration, sets its value when provided, and selects the
 * path after the last command succeeds. A path already created in the form
 * skips `secret/create`, allowing a failed `secret/set` to be retried. The
 * field can show a created path before the catalog lists it.
 */
function useSecretCreation(
  context: Context,
  select: (path: string) => void,
): { creation: ElementSecretCreation; created: string[] } {
  const [request, setRequest] = useState<SecretCreationRequest | null>(null);
  const [created, setCreated] = useState<string[]>([]);
  const attempts = useRef(0);
  const keys = request === null ? [] : [String(request.attempt)];
  const scopes = useKeyedScopes(keys);
  const run =
    request === null
      ? null
      : scopes.run(keys[0]!, () => {
          const commands = useMemo(
            () => ({
              create: request.create
                ? expr('@expr/command', {
                    'secret/create': {
                      path: request.path,
                      ...(request.env !== null && { env: request.env }),
                    },
                  })
                : null,
              set:
                request.value === null
                  ? null
                  : expr('@expr/command', {
                      'secret/set': { path: request.path, value: request.value },
                    }),
            }),
            [request],
          );
          const finish = useMemo(() => () => select(request.path), [request, select]);
          const create = useSecretCommand(
            'create',
            commands.create,
            context,
            commands.set === null ? finish : null,
          );
          const set = useSecretCommand('set', create.done ? commands.set : null, context, finish);
          return {
            created: commands.create !== null && create.done ? request.path : null,
            done: create.done && set.done,
            error: create.error ?? set.error,
          };
        });
  // The state write takes effect in this cycle through `paths`; later cycles read it.
  const paths =
    run !== null && run.created !== null && !created.includes(run.created)
      ? [...created, run.created]
      : created;
  if (paths !== created) {
    setCreated(paths);
  }
  // A finished request has selected its path, so its commands can be dropped.
  if (run !== null && run.done) {
    setRequest(null);
  }
  return {
    creation: {
      create: ({ path, env, value }) => {
        if (paths.includes(path) && value === null) {
          select(path);
          setRequest(null);
          return;
        }
        attempts.current += 1;
        setRequest({ path, env, value, create: !paths.includes(path), attempt: attempts.current });
      },
      busy: run !== null && !run.done && run.error === null,
      ...(run !== null && run.error !== null && { error: run.error }),
    },
    created: paths,
  };
}

/** The state of a submit step's `check` for the values bound in the step. */
interface SubmitCheck {
  /** The compiled check, or `null` without a `check` or before the step opens. */
  output$: Observable<unknown> | null;
  /** `true` without a `check`, and once the check resolves and its work settles. */
  passed: boolean;
  error: Error | null;
}

/** A failure that names a form field, with the step that shows the field. */
interface FieldFailure {
  error: Error;
  key: string;
  step: number;
}

/**
 * Returns the form field named by a failed `@expr/command`, or `null` when the
 * error has no option matching a field key such as `name` or `params.owner`.
 */
function fieldFailureOf(
  error: Error | null,
  slots: readonly FormSlot[],
  steps: readonly FormStep[],
): FieldFailure | null {
  let option: string | null = null;
  if (
    error === null ||
    !someError(error, (cause) => {
      option = CommandFailedError.is(cause) ? cause.option : null;
      return option !== null;
    })
  ) {
    return null;
  }
  const slot = slots.find(({ field }) => field.key === option);
  return slot === undefined ? null : { error, key: slot.field.key, step: steps.indexOf(slot.step) };
}

/**
 * Runs the submit step's `check` with `values` bound each time the step opens.
 * The check passes once its output resolves and the work it started settles,
 * so a command passes at completion, not at its first event table. A compile
 * failure is reported as the check's error. The button is enabled when no
 * `check` is configured.
 */
function useSubmitCheck(
  check: ExpressibleUnknown | undefined,
  values: FormValues | null,
): SubmitCheck {
  const opened = useRef(0);
  const activation = useMemo((): ActionActivation | null => {
    if (values === null) {
      return null;
    }
    opened.current += 1;
    return { key: String(opened.current), context: new Map([['values', of(values)]]) };
  }, [values]);
  const expression =
    check === undefined ? null : isExpression(check) ? check : expr('@expr/literal', check);
  const run = useActionRun(expression, activation);
  if (run.output$ === null) {
    return { output$: null, passed: true, error: null };
  }
  return { output$: run.output$, passed: run.succeeded, error: run.error };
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
      const { creation, created } = useSecretCreation(context, select);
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
    // The values bound in the submit step, captured when the step opens.
    const [stepValues, setStepValues] = useState<FormValues | null>(null);
    // Show messages after a step's first advance attempt or after submit.
    const [checked, setChecked] = useState<ReadonlySet<number>>(new Set());
    // The step reports an action `submit` inline, so it can show the run's
    // failure beside a field and render `success` after it. A surface opens as a detail.
    const stepSelection = useTriggerableSelection<FormValues>(
      submitStep?.submit,
      valuesOf,
      null,
      'inline',
    );
    const run = stepSelection.run;
    // Navigating or submitting the fields again would clear the running submit,
    // which can discard a write already underway.
    const submitting = run?.running === true;
    const check = useSubmitCheck(submitStep?.check, stepValues);
    const stepError = run?.error ?? check.error;
    const failure = fieldFailureOf(stepError, slots, steps);
    // A failure that names a field returns to the field's step once.
    const returned = useRef<Error | null>(null);
    let shownStep = activeStep;
    if (failure !== null && returned.current !== failure.error) {
      returned.current = failure.error;
      shownStep = failure.step;
      // The cycle reads `shownStep`; the state keeps the step for later cycles.
      setActiveStep(failure.step);
    }
    // A submit step sits after the field steps, at index `steps.length`.
    const active = Math.min(shownStep, submitStep === null ? steps.length - 1 : steps.length);
    /** The failure's message for the field it names, until the field's value changes. */
    const checkErrorOf = (state: FieldState): string | null =>
      failure !== null &&
      failure.key === state.field.key &&
      stepValues !== null &&
      sameValue(state.subject.value, seedOf(state.field, stepValues))
        ? failure.error.message
        : null;
    const stepValid = (index: number) =>
      stepStates[index]!.every((state) => errorOf(state) === null);

    // A submit carries the values the user typed, so there is no
    // representative selection for a headless render to activate.
    const selection = useTriggerableSelection<FormValues>(
      submitTriggerable,
      valuesOf,
      null,
      'notify',
    );
    const onSubmit = () => {
      if (submitting) {
        return;
      }
      setChecked(new Set(steps.keys()));
      if (!steps.every((_, index) => stepValid(index))) {
        return;
      }
      if (submitStep === null) {
        selection.onActivate?.(submittedValues(states));
      } else {
        stepSelection.clear();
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
                extend: {
                  ...literalExtend(valuesOf(stepValues)),
                  ...(check.output$ !== null && { check: asExpression(check.output$) }),
                },
                block: submitStepChild,
              },
            },
      [submitStepChild, stepValues, check.output$],
    );
    const success = submitStep?.success;
    const successNode = useMemo(
      (): Block | null =>
        success === undefined || stepValues === null || run === null || run.output$ === null
          ? null
          : {
              '@block/context': {
                extend: {
                  ...literalExtend(valuesOf(stepValues)),
                  run: asExpression(run.output$),
                },
                block: success,
              },
            },
      [success, stepValues, run],
    );
    const next = () => {
      if (submitting) {
        return;
      }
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
              busy: submitting,
              next,
              back: () => {
                if (!submitting) {
                  setActiveStep(Math.max(active - 1, 0));
                }
              },
              edit: (step) => {
                if (!submitting) {
                  setActiveStep(Math.min(step, active));
                }
              },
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
                submit: elementSubmitOf(
                  stepSubmitTitle ?? 'Submit',
                  stepSelection,
                  () => {
                    if (stepValues !== null && check.passed) {
                      stepSelection.onActivate?.(stepValues);
                    }
                  },
                  // A success block takes over after a run succeeds, such as a redirect.
                  !check.passed || (run?.succeeded === true && submitStep.success !== undefined),
                ),
                ...(stepError !== null && { error: stepError.message }),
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
              error: (checked.has(index) ? errorOf(state) : null) ?? checkErrorOf(state),
            };
          }),
        })),
        submit: elementSubmitOf(
          submitTitle ?? (submitStep === null ? 'Submit' : 'Next'),
          selection,
          onSubmit,
          submitting,
        ),
        children: {
          ...(child !== null && { block: child }),
          ...(formPreview !== undefined && { preview: formPreview }),
          completed: completed.children,
          ...(submitStepNode !== null &&
            active === steps.length &&
            check.error === null && { submitStep: submitStepNode }),
          ...(successNode !== null &&
            active === steps.length &&
            run?.succeeded === true && { success: successNode }),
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
