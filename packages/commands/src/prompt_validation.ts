import { isDuration } from '@noemata/std/duration.ts';
import { isISODate } from '@noemata/std/iso_date.ts';
import type { MultiSelectPrompt, NumberPrompt, SecretPrompt, SelectPrompt } from './command_io.ts';
import { CommandInputError } from './command_input_errors.ts';

/**
 * Returns `value` when `error` is `null`, after checking the command's signal;
 * throws `CommandInputError` with the message otherwise.
 */
export function checkedAnswer<T>(signal: AbortSignal, value: T, error: string | null): T {
  signal.throwIfAborted();
  if (error !== null) {
    throw new CommandInputError(error);
  }
  return value;
}

/** Validates text without trimming or otherwise changing the answer. */
export function stringPromptError(prompt: SecretPrompt, value: string): string | null {
  if (prompt.required && value.length === 0) {
    return 'A value is required.';
  }
  return prompt.validate?.(value) ?? null;
}

/** Rejects a selection that does not name an offered option. */
export function assertSelectAnswer<T extends string>(prompt: SelectPrompt<T>, value: T): void {
  if (!prompt.options.some((option) => option.value === value)) {
    throw new CommandInputError('Select one of the offered options.');
  }
}

/** Rejects missing required selections, duplicates, and values outside the options. */
export function assertMultiSelectAnswer<T extends string>(
  prompt: MultiSelectPrompt<T>,
  values: T[],
): void {
  if (prompt.required && values.length === 0) {
    throw new CommandInputError('Select at least one option.');
  }
  if (
    new Set(values).size !== values.length ||
    values.some((value) => !prompt.options.some((option) => option.value === value))
  ) {
    throw new CommandInputError('Select distinct values from the offered options.');
  }
}

/** Parses typed input for a number prompt; `NaN` when the text is empty or not numeric. */
export function parseNumberAnswer(text: string): number {
  const trimmed = text.trim();
  return trimmed === '' ? Number.NaN : Number(trimmed);
}

/** Validates a number answer against the prompt's bounds. */
export function numberPromptError(
  prompt: Pick<NumberPrompt, 'minimum' | 'maximum' | 'integer'>,
  value: number,
): string | null {
  if (!Number.isFinite(value)) {
    return 'Enter a number.';
  }
  if (prompt.integer === true && !Number.isInteger(value)) {
    return 'Enter a whole number.';
  }
  if (prompt.minimum !== undefined && value < prompt.minimum) {
    return `Enter a number of at least ${prompt.minimum}.`;
  }
  if (prompt.maximum !== undefined && value > prompt.maximum) {
    return `Enter a number of at most ${prompt.maximum}.`;
  }
  return null;
}

/** Validates a date answer against the accepted format and `Date.parse`. */
export function datePromptError(value: string): string | null {
  return isISODate(value)
    ? null
    : 'Enter a date as YYYY-MM-DD, or a date-time such as 2026-10-21T09:30:00Z.';
}

/** Validates a duration answer: a positive integer count with a unit (ms, s, m, h, d). */
export function durationPromptError(value: string): string | null {
  return isDuration(value) ? null : 'Enter a duration such as 30s, 5m, 1h, or 7d.';
}
