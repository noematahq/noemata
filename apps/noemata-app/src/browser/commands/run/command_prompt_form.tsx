import {
  Button,
  Checkbox,
  Field,
  Fieldset,
  HStack,
  Input,
  RadioGroup,
  Stack,
  Text,
} from '@chakra-ui/react';
import { useState, type FormEvent, type ReactNode } from 'react';
import type {
  ConfirmPrompt,
  DatePrompt,
  DurationPrompt,
  MultiSelectPrompt,
  NumberPrompt,
  SecretPrompt,
  SelectOption,
  SelectPrompt,
  TextPrompt,
} from '@noemata/commands/command_io.ts';
import {
  datePromptError,
  durationPromptError,
  numberPromptError,
  parseNumberAnswer,
  stringPromptError,
} from '@noemata/commands/prompt_validation.ts';
import { CheckboxControl } from '../../ui/checkbox_control.tsx';
import { FormDateInput } from '../../components/elements/form/form_date_input.tsx';
import type { CommandPromptAnswer, CommandPromptRequest } from './command_run_transcript.ts';

/** Labels and handlers for the prompt form's actions. */
export interface CommandPromptActions {
  /** Submits an answer and returns a validation message when the answer is refused. */
  answer(answer: CommandPromptAnswer): string | null;
  cancel(): void;
  submitLabel: string;
  cancelLabel: string;
}

export interface CommandPromptFormProps {
  request: CommandPromptRequest;
  /** Initial answer for the form; `null` uses the prompt's initial value. */
  draft: CommandPromptAnswer | null;
  actions: CommandPromptActions;
}

/**
 * Renders a prompt as a form. Enter submits the answer, which the run validates
 * again; a rejected answer leaves the form open with a validation message.
 */
export function CommandPromptForm({ request, draft, actions }: CommandPromptFormProps) {
  if ('select' in request) {
    const initial = draft !== null && 'select' in draft ? draft.select : null;
    return <SelectForm prompt={request.select} initial={initial} actions={actions} />;
  }
  if ('confirm' in request) {
    const initial = draft !== null && 'confirm' in draft ? draft.confirm : null;
    return <ConfirmForm prompt={request.confirm} initial={initial} actions={actions} />;
  }
  if ('multiselect' in request) {
    const initial = draft !== null && 'multiselect' in draft ? draft.multiselect : null;
    return <MultiSelectForm prompt={request.multiselect} initial={initial} actions={actions} />;
  }
  if ('number' in request) {
    const initial = draft !== null && 'number' in draft ? draft.number : null;
    return <NumberForm prompt={request.number} initial={initial} actions={actions} />;
  }
  if ('date' in request) {
    const initial = draft !== null && 'date' in draft ? draft.date : null;
    return <DateForm prompt={request.date} initial={initial} actions={actions} />;
  }
  if ('duration' in request) {
    const initial = draft !== null && 'duration' in draft ? draft.duration : null;
    return <DurationForm prompt={request.duration} initial={initial} actions={actions} />;
  }
  if ('secret' in request) {
    const initial = draft !== null && 'secret' in draft ? draft.secret : null;
    return <SecretForm prompt={request.secret} initial={initial} actions={actions} />;
  }
  const initial = draft !== null && 'text' in draft ? draft.text : null;
  return <TextForm prompt={request.text} initial={initial} actions={actions} />;
}

/** Prompt data, an optional starting answer, and form actions. */
interface FormProps<P, A> {
  prompt: P;
  initial: A | null;
  actions: CommandPromptActions;
}

function TextForm({ prompt, initial, actions }: FormProps<TextPrompt, string>) {
  return (
    <TypedForm
      message={prompt.message}
      initialValue={initial ?? prompt.initialValue ?? ''}
      validate={(value) => stringPromptError(prompt, value)}
      answer={(text) => ({ text })}
      actions={actions}
      input={(value, setValue, invalid) => (
        <TextInput
          value={value}
          setValue={setValue}
          invalid={invalid}
          {...(prompt.placeholder !== undefined && { placeholder: prompt.placeholder })}
        />
      )}
    />
  );
}

function SecretForm({ prompt, initial, actions }: FormProps<SecretPrompt, string>) {
  return (
    <TypedForm
      message={prompt.message}
      initialValue={initial ?? ''}
      validate={(value) => stringPromptError(prompt, value)}
      answer={(secret) => ({ secret })}
      actions={actions}
      input={(value, setValue, invalid) => (
        <TextInput value={value} setValue={setValue} invalid={invalid} type="password" />
      )}
    />
  );
}

function NumberForm({ prompt, initial, actions }: FormProps<NumberPrompt, number>) {
  return (
    <TypedForm
      message={prompt.message}
      initialValue={(initial ?? prompt.initialValue)?.toString() ?? ''}
      validate={(value) => numberPromptError(prompt, parseNumberAnswer(value))}
      answer={(value) => ({ number: parseNumberAnswer(value) })}
      actions={actions}
      input={(value, setValue, invalid) => (
        <TextInput value={value} setValue={setValue} invalid={invalid} inputMode="decimal" />
      )}
    />
  );
}

function DateForm({ prompt, initial, actions }: FormProps<DatePrompt, string>) {
  return (
    <TypedForm
      message={prompt.message}
      initialValue={initial ?? prompt.initialValue ?? ''}
      validate={datePromptError}
      answer={(date) => ({ date })}
      actions={actions}
      input={(value, setValue, invalid) => (
        <FormDateInput value={value} setValue={setValue} disabled={false} invalid={invalid} />
      )}
    />
  );
}

function DurationForm({ prompt, initial, actions }: FormProps<DurationPrompt, string>) {
  return (
    <TypedForm
      message={prompt.message}
      initialValue={initial ?? prompt.initialValue ?? ''}
      validate={durationPromptError}
      answer={(duration) => ({ duration })}
      actions={actions}
      input={(value, setValue, invalid) => (
        <TextInput
          value={value}
          setValue={setValue}
          invalid={invalid}
          placeholder={prompt.placeholder ?? '5m'}
        />
      )}
    />
  );
}

/** Renders text, secret, number, date, and duration prompts as typed inputs. */
function TypedForm({
  message,
  initialValue,
  validate,
  answer,
  actions,
  input,
}: {
  message: string;
  initialValue: string;
  validate(value: string): string | null;
  answer(value: string): CommandPromptAnswer;
  actions: CommandPromptActions;
  input(value: string, setValue: (value: string) => void, invalid: boolean): ReactNode;
}) {
  const [value, setValue] = useState(initialValue);
  const [error, setError] = useState<string | null>(null);
  return (
    <PromptShell
      layout="field"
      message={message}
      error={error}
      onSubmit={() => setError(validate(value) ?? actions.answer(answer(value)))}
      actions={actions}
    >
      {input(
        value,
        (next) => {
          setValue(next);
          // Update the validation message as the user edits an invalid value.
          if (error !== null) {
            setError(validate(next));
          }
        },
        error !== null,
      )}
    </PromptShell>
  );
}

function SelectForm({ prompt, initial, actions }: FormProps<SelectPrompt<string>, string>) {
  const [value, setValue] = useState(
    initial ?? prompt.initialValue ?? prompt.options[0]?.value ?? '',
  );
  const [error, setError] = useState<string | null>(null);
  return (
    <PromptShell
      layout="group"
      message={prompt.message}
      error={error}
      onSubmit={() => setError(actions.answer({ select: value }))}
      actions={actions}
    >
      <RadioGroup.Root
        size="sm"
        value={value}
        onValueChange={(details) => {
          setValue(details.value ?? '');
          setError(null);
        }}
      >
        <Stack gap="sm">
          {prompt.options.map((option) => (
            <RadioGroup.Item key={option.value} value={option.value} alignItems="start">
              <RadioGroup.ItemHiddenInput autoFocus={option.value === value} />
              <RadioGroup.ItemIndicator />
              <Stack gap="none">
                <RadioGroup.ItemText>{option.label}</RadioGroup.ItemText>
                <OptionHint option={option} />
              </Stack>
            </RadioGroup.Item>
          ))}
        </Stack>
      </RadioGroup.Root>
    </PromptShell>
  );
}

function MultiSelectForm({
  prompt,
  initial,
  actions,
}: FormProps<MultiSelectPrompt<string>, string[]>) {
  const [values, setValues] = useState<string[]>(initial ?? prompt.initialValues ?? []);
  const [error, setError] = useState<string | null>(null);
  return (
    <PromptShell
      layout="group"
      message={prompt.message}
      error={error}
      onSubmit={() => setError(actions.answer({ multiselect: values }))}
      actions={actions}
    >
      <Checkbox.Group
        value={values}
        onValueChange={(next) => {
          setValues(next);
          setError(null);
        }}
      >
        <Stack gap="sm">
          {prompt.options.map((option, index) => (
            <Checkbox.Root key={option.value} value={option.value} size="sm" alignItems="start">
              <Checkbox.HiddenInput autoFocus={index === 0} />
              <CheckboxControl />
              <Stack gap="none">
                <Checkbox.Label>{option.label}</Checkbox.Label>
                <OptionHint option={option} />
              </Stack>
            </Checkbox.Root>
          ))}
        </Stack>
      </Checkbox.Group>
    </PromptShell>
  );
}

/** Renders Yes and No buttons; Enter submits the selected answer, defaulting to Yes. */
function ConfirmForm({ prompt, initial: draft, actions }: FormProps<ConfirmPrompt, boolean>) {
  const initial = draft ?? prompt.initialValue ?? true;
  const [error, setError] = useState<string | null>(null);
  return (
    <PromptShell
      layout="group"
      message={prompt.message}
      error={error}
      onSubmit={() => setError(actions.answer({ confirm: initial }))}
      actions={actions}
      buttons={
        <>
          <Button
            type={initial ? 'submit' : 'button'}
            autoFocus={initial}
            variant={initial ? 'primary' : 'secondary'}
            onClick={initial ? undefined : () => setError(actions.answer({ confirm: true }))}
          >
            Yes
          </Button>
          <Button
            type={initial ? 'button' : 'submit'}
            autoFocus={!initial}
            variant={initial ? 'secondary' : 'primary'}
            onClick={initial ? () => setError(actions.answer({ confirm: false })) : undefined}
          >
            No
          </Button>
        </>
      }
    />
  );
}

/**
 * Renders the question, input controls, validation message, and actions.
 * A single input uses a field label; a group uses a fieldset legend.
 */
function PromptShell({
  layout,
  message,
  error,
  onSubmit,
  actions,
  buttons,
  children,
}: {
  layout: 'field' | 'group';
  message: string;
  error: string | null;
  onSubmit(): void;
  actions: CommandPromptActions;
  /** Custom buttons in place of the submit button. */
  buttons?: ReactNode;
  children?: ReactNode;
}) {
  const submit = (event: FormEvent) => {
    event.preventDefault();
    onSubmit();
  };
  const row = (
    <HStack gap="sm">
      {buttons ?? (
        <Button type="submit" variant="primary">
          {actions.submitLabel}
        </Button>
      )}
      <Button type="button" variant="ghost" onClick={actions.cancel}>
        {actions.cancelLabel}
      </Button>
    </HStack>
  );
  if (layout === 'field') {
    return (
      <Stack as="form" gap="md" onSubmit={submit}>
        <Field.Root invalid={error !== null} gap="sm">
          <Field.Label fontWeight="semibold" fontSize="md">
            {message}
          </Field.Label>
          {children}
          {error === null ? null : <Field.ErrorText>{error}</Field.ErrorText>}
        </Field.Root>
        {row}
      </Stack>
    );
  }
  return (
    <Stack as="form" gap="md" onSubmit={submit}>
      <Fieldset.Root invalid={error !== null} gap="sm">
        <Fieldset.Legend fontWeight="semibold" fontSize="md" color="fg">
          {message}
        </Fieldset.Legend>
        {children === undefined ? null : <Fieldset.Content mt="none">{children}</Fieldset.Content>}
        {error === null ? null : <Fieldset.ErrorText>{error}</Fieldset.ErrorText>}
      </Fieldset.Root>
      {row}
    </Stack>
  );
}

function TextInput({
  value,
  setValue,
  invalid,
  placeholder,
  type = 'text',
  inputMode,
}: {
  value: string;
  setValue(value: string): void;
  invalid: boolean;
  placeholder?: string;
  type?: 'text' | 'password';
  inputMode?: 'decimal';
}) {
  return (
    <Input
      size="sm"
      autoFocus
      type={type}
      inputMode={inputMode}
      value={value}
      placeholder={placeholder}
      aria-invalid={invalid || undefined}
      autoComplete="off"
      onChange={(event) => setValue(event.target.value)}
    />
  );
}

function OptionHint({ option }: { option: SelectOption<string> }) {
  return option.hint === undefined ? null : (
    <Text textStyle="caption" color="fg.muted">
      {option.hint}
    </Text>
  );
}
