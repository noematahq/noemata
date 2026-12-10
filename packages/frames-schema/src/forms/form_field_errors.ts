import {
  datePromptError,
  durationPromptError,
  numberPromptError,
} from '@noemata/commands/prompt_validation.ts';
import { isSecretReference } from '../secrets/secret_reference.ts';
import type { FormField } from './form_definition.ts';

/** An option a `select`, `multiselect`, or `secret` field offers. */
export interface FormFieldOption {
  value: string;
}

/**
 * Returns a validation message for an invalid field value, or `null` when the
 * value is valid. Empty values pass unless `field` is required. Selection
 * values must match an offered option when the resolved option list is nonempty.
 */
export function formFieldValueError(
  field: FormField,
  value: unknown,
  options: readonly FormFieldOption[] = [],
): string | null {
  if (isEmpty(value)) {
    return field.required === true ? 'A value is required.' : null;
  }
  if ('text' in field) {
    return typeof value === 'string' ? textFieldError(field.text, value) : 'Enter text.';
  }
  if ('number' in field) {
    return typeof value === 'number' ? numberPromptError(field.number, value) : 'Enter a number.';
  }
  if ('date' in field) {
    return typeof value === 'string' ? datePromptError(value) : 'Enter a date.';
  }
  if ('duration' in field) {
    return typeof value === 'string' ? durationPromptError(value) : 'Enter a duration.';
  }
  if ('confirm' in field) {
    return typeof value === 'boolean' ? null : 'Choose yes or no.';
  }
  if ('secret' in field) {
    return isSecretReference(value) && offered(options, value['@expr/secret'])
      ? null
      : 'Choose a declared secret.';
  }
  if ('select' in field) {
    return typeof value === 'string' && offered(options, value)
      ? null
      : 'Select one of the offered options.';
  }
  return Array.isArray(value) &&
    new Set(value).size === value.length &&
    value.every((item) => typeof item === 'string' && offered(options, item))
    ? null
    : 'Select distinct values from the offered options.';
}

/** Returns a validation message when `value` fails the text field's `pattern`, or `null`. */
export function textFieldError(text: { pattern?: string }, value: string): string | null {
  return text.pattern === undefined || new RegExp(text.pattern, 'u').test(value)
    ? null
    : `Enter a value that matches the pattern ${text.pattern}.`;
}

function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/** Whether `value` is offered by `options`; an empty list accepts every value. */
function offered(options: readonly FormFieldOption[], value: string): boolean {
  return options.length === 0 || options.some((option) => option.value === value);
}
