import {
  Button,
  Checkbox,
  Field,
  HStack,
  Input,
  NumberInput,
  RadioGroup,
  Stack,
} from '@chakra-ui/react';
import { useState, type ReactNode } from 'react';
import type {
  ElementFormField,
  ElementFormOptions,
} from '@noemata/frames/shared/blocks/nodes/blocks/form/form_element.ts';
import { createStateSetter } from '@noemata/frames/shared/blocks/runtime/hooks/use_state.ts';
import { isSecretReference } from '@noemata/frames-schema/secrets/secret_reference.ts';
import { CheckboxControl } from '../../../ui/checkbox_control.tsx';
import { OptionComponent } from '../option/option_component.tsx';
import { FormDateInput } from './form_date_input.tsx';
import { FormSecretCreation } from './form_secret_creation.tsx';

const noop = () => {};

/** A select over `options`, writing one path or a list of values through `setValue`. */
function OptionsInput({
  clearable,
  options,
  multiple,
  selected,
  onSelect,
  placeholder,
  disabled,
}: {
  clearable: boolean;
  options: ElementFormOptions;
  multiple: boolean;
  selected: string | string[];
  onSelect(value: string | string[]): void;
  placeholder: string;
  disabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <OptionComponent
      placeholder={placeholder}
      multiple={multiple}
      selected={selected}
      {...(!disabled && {
        setSelected: createStateSetter<string | string[]>(() => selected, onSelect),
      })}
      input=""
      setInput={noop}
      options={options.options}
      search="client"
      clearable={clearable}
      display="full"
      loading={options.loading}
      {...(options.error !== undefined && { error: options.error })}
      open={open}
      setOpen={createStateSetter<boolean>(() => open, setOpen)}
      width="fill"
    />
  );
}

/** The text typed into a number input and the value it was written as. */
interface NumberDraft {
  text: string;
  value: number | undefined;
}

/** A number input that keeps the typed text and writes a number, or `NaN` for text that is not one. */
function NumberField({
  value,
  setValue,
  minimum,
  maximum,
  integer,
  disabled,
  invalid,
}: {
  value: unknown;
  setValue(value: number | undefined): void;
  minimum?: number;
  maximum?: number;
  integer: boolean;
  disabled: boolean;
  invalid: boolean;
}) {
  const [draft, setDraft] = useState<NumberDraft>({ text: '', value: undefined });
  // A value the input did not write, such as a default or a reset, replaces the typed text.
  const external = !Object.is(value, draft.value);
  const text = !external
    ? draft.text
    : typeof value === 'number' && !Number.isNaN(value)
      ? String(value)
      : '';
  return (
    <NumberInput.Root
      size="sm"
      value={text}
      min={minimum}
      max={maximum}
      step={integer ? 1 : undefined}
      disabled={disabled}
      invalid={invalid}
      onValueChange={(details) => {
        const next = details.value.trim() === '' ? undefined : details.valueAsNumber;
        setDraft({ text: details.value, value: next });
        setValue(next);
      }}
    >
      <NumberInput.Control />
      <NumberInput.Input />
    </NumberInput.Root>
  );
}

/** Durations a duration field offers as one-click choices. */
const DURATION_PRESETS = ['1m', '5m', '15m', '1h'] as const;

/** The control of one field, chosen by its kind. */
function FieldInput({ field, disabled }: { field: ElementFormField; disabled: boolean }) {
  const { input, value, setValue } = field;
  const invalid = field.error !== null;
  if ('duration' in input) {
    return (
      <Stack gap="xs">
        <Input
          size="sm"
          value={typeof value === 'string' ? value : ''}
          placeholder="5m"
          disabled={disabled}
          aria-invalid={invalid || undefined}
          onChange={(event) => setValue(event.target.value)}
        />
        <HStack gap="xs">
          {DURATION_PRESETS.map((preset) => (
            <Button
              key={preset}
              size="2xs"
              variant={value === preset ? 'subtle' : 'ghost'}
              aria-pressed={value === preset}
              disabled={disabled}
              onClick={() => setValue(preset)}
            >
              {preset}
            </Button>
          ))}
        </HStack>
      </Stack>
    );
  }
  if ('text' in input) {
    return (
      <Input
        size="sm"
        value={typeof value === 'string' ? value : ''}
        placeholder={input.text.placeholder}
        disabled={disabled}
        aria-invalid={invalid || undefined}
        onChange={(event) => setValue(event.target.value)}
      />
    );
  }
  if ('number' in input) {
    return (
      <NumberField
        value={value}
        setValue={setValue}
        integer={input.number.integer}
        {...(input.number.minimum !== undefined && { minimum: input.number.minimum })}
        {...(input.number.maximum !== undefined && { maximum: input.number.maximum })}
        disabled={disabled}
        invalid={invalid}
      />
    );
  }
  if ('date' in input) {
    return (
      <FormDateInput
        value={typeof value === 'string' ? value : ''}
        setValue={setValue}
        disabled={disabled}
        invalid={invalid}
      />
    );
  }
  if ('confirm' in input) {
    return (
      <Checkbox.Root
        checked={value === true}
        disabled={disabled}
        invalid={invalid}
        onCheckedChange={(details) => setValue(details.checked === true)}
      >
        <Checkbox.HiddenInput />
        <CheckboxControl />
        <Checkbox.Label>{field.title}</Checkbox.Label>
      </Checkbox.Root>
    );
  }
  if ('select' in input) {
    return (
      <OptionsInput
        clearable={!field.required}
        options={input.select}
        multiple={false}
        selected={typeof value === 'string' ? value : ''}
        onSelect={setValue}
        placeholder="Select…"
        disabled={disabled}
      />
    );
  }
  if ('multiselect' in input) {
    return (
      <OptionsInput
        clearable={!field.required}
        options={input.multiselect}
        multiple
        selected={Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []}
        onSelect={setValue}
        placeholder="Select…"
        disabled={disabled}
      />
    );
  }
  return <SecretInput field={field} input={input} disabled={disabled} />;
}

/** Whether a secret field selects a declared secret or creates a declaration. */
type SecretSource = 'existing' | 'new';

/**
 * A secret field: a choice between selecting a declared secret and creating
 * a declaration. The field returns to the selection once a created
 * declaration is selected.
 */
function SecretInput({
  field,
  input,
  disabled,
}: {
  field: ElementFormField;
  input: Extract<ElementFormField['input'], { secret: unknown }>;
  disabled: boolean;
}) {
  const { value, setValue } = field;
  const { creation } = input.secret;
  const selected = isSecretReference(value) ? value['@expr/secret'] : '';
  const [source, setSource] = useState<{ source: SecretSource; selected: string }>({
    source: 'existing',
    selected,
  });
  // A creation selects its path, which changes the selection while `new` is shown.
  if (source.source === 'new' && selected !== '' && selected !== source.selected) {
    setSource({ source: 'existing', selected });
  }
  return (
    <Stack gap="sm">
      <RadioGroup.Root
        size="sm"
        value={source.source}
        disabled={disabled || creation.busy}
        onValueChange={(details) =>
          setSource({ source: details.value === 'new' ? 'new' : 'existing', selected })
        }
      >
        <HStack gap="lg">
          <RadioGroup.Item value="existing">
            <RadioGroup.ItemHiddenInput />
            <RadioGroup.ItemIndicator />
            <RadioGroup.ItemText>Existing secret</RadioGroup.ItemText>
          </RadioGroup.Item>
          <RadioGroup.Item value="new">
            <RadioGroup.ItemHiddenInput />
            <RadioGroup.ItemIndicator />
            <RadioGroup.ItemText>New secret</RadioGroup.ItemText>
          </RadioGroup.Item>
        </HStack>
      </RadioGroup.Root>
      {source.source === 'existing' ? (
        <OptionsInput
          clearable={!field.required}
          options={input.secret}
          multiple={false}
          selected={selected}
          onSelect={(path) => setValue(path === '' ? undefined : { '@expr/secret': path })}
          placeholder="Choose a secret"
          disabled={disabled || creation.busy}
        />
      ) : (
        <FormSecretCreation fieldKey={field.key} creation={creation} disabled={disabled} />
      )}
    </Stack>
  );
}

/** One field: label, control, description, message, and the field's `preview`. */
export function FormFieldControl({
  field,
  preview,
  disabled,
}: {
  field: ElementFormField;
  preview: ReactNode;
  disabled: boolean;
}) {
  const labelled = !('confirm' in field.input);
  return (
    <Stack gap="sm">
      <Field.Root required={field.required} invalid={field.error !== null} disabled={disabled}>
        {labelled && (
          <Field.Label>
            {field.title}
            <Field.RequiredIndicator />
          </Field.Label>
        )}
        <FieldInput field={field} disabled={disabled} />
        {field.description !== undefined && (
          <Field.HelperText>{field.description}</Field.HelperText>
        )}
        {field.error !== null && <Field.ErrorText>{field.error}</Field.ErrorText>}
      </Field.Root>
      {preview}
    </Stack>
  );
}
