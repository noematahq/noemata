import type { Readable, Writable } from 'node:stream';
import { confirm, isCancel, multiselect, password, select, text } from '@clack/prompts';
import { withScopedSignal } from '@noemata/std/abort.ts';
import type { CommandIO, CommandOutput } from '@noemata/commands/command_io.ts';
import {
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import {
  assertMultiSelectAnswer,
  checkedAnswer,
  datePromptError,
  durationPromptError,
  numberPromptError,
  parseNumberAnswer,
  stringPromptError,
} from '@noemata/commands/prompt_validation.ts';

/** Creates terminal prompts on the supplied streams, cancelled by the command's signal. */
export function createTerminalCommandIO(
  output: CommandOutput,
  streams: { input: Readable; output: Writable },
  signal: AbortSignal,
): CommandIO {
  let active = false;
  const common = streams;
  const ask = async <T>(start: (signal: AbortSignal) => Promise<T | symbol>): Promise<T> => {
    signal.throwIfAborted();
    if (active) {
      throw new CommandInputError('Another prompt is already active.');
    }
    active = true;
    let value: T | symbol;
    try {
      value = await withScopedSignal(signal, start);
    } finally {
      active = false;
    }
    signal.throwIfAborted();
    if (isCancel(value)) {
      throw new CommandCancelledError();
    }
    return value;
  };
  const checked = <T>(value: T, error: string | null): T => checkedAnswer(signal, value, error);
  /**
   * Asks for typed text, validated with `error` while editing, and returns
   * the parsed answer after the same check.
   */
  const typed = async <T>(
    prompt: { message: string; initialValue?: string; placeholder?: string },
    parse: (value: string) => T,
    error: (value: T) => string | null,
  ): Promise<T> => {
    const value = parse(
      await ask((signal) =>
        text({
          ...common,
          signal,
          message: prompt.message,
          initialValue: prompt.initialValue,
          placeholder: prompt.placeholder,
          validate: (value) => error(parse(value ?? '')) ?? undefined,
        }),
      ),
    );
    return checked(value, error(value));
  };
  const asIs = (value: string) => value;
  return {
    mode: 'interactive',
    intro: (title) => output.intro(title),
    outro: (message) => output.outro(message),
    note: (message, title) => output.note(message, title),
    log: (level, message) => output.log(level, message),
    progress: (message, options) => output.progress(message, options),
    select: async (prompt) => {
      signal.throwIfAborted();
      if (prompt.options.length === 0) {
        throw new CommandInputError('A selection prompt requires at least one option.');
      }
      const value = await ask((signal) =>
        select<string>({
          ...common,
          signal,
          message: prompt.message,
          options: prompt.options,
          initialValue: prompt.initialValue,
        }),
      );
      // The terminal only returns option values; retain the command's literal option type.
      const selected = prompt.options.find((option) => option.value === value)?.value;
      if (selected === undefined) {
        throw new CommandInputError('Select one of the offered options.');
      }
      return selected;
    },
    confirm: (prompt) =>
      ask((signal) =>
        confirm({ ...common, signal, message: prompt.message, initialValue: prompt.initialValue }),
      ),
    text: (prompt) => typed(prompt, asIs, (value) => stringPromptError(prompt, value)),
    secret: async (prompt) => {
      const value = await ask((signal) =>
        password({
          ...common,
          signal,
          message: prompt.message,
          validate: (value) => stringPromptError(prompt, value ?? '') ?? undefined,
        }),
      );
      return checked(value, stringPromptError(prompt, value));
    },
    number: (prompt) =>
      typed(
        { message: prompt.message, initialValue: prompt.initialValue?.toString() },
        parseNumberAnswer,
        (value) => numberPromptError(prompt, value),
      ),
    date: (prompt) => typed(prompt, asIs, datePromptError),
    duration: (prompt) => typed(prompt, asIs, durationPromptError),
    multiselect: async (prompt) => {
      signal.throwIfAborted();
      if (prompt.options.length === 0) {
        assertMultiSelectAnswer(prompt, []);
        return [];
      }
      const values = await ask((signal) =>
        multiselect<string>({
          ...common,
          signal,
          message: prompt.message,
          options: prompt.options,
          initialValues: prompt.initialValues,
          required: prompt.required ?? false,
        }),
      );
      const selected = values.map((value) => {
        const option = prompt.options.find((option) => option.value === value);
        if (!option) {
          throw new CommandInputError('Select values from the offered options.');
        }
        return option.value;
      });
      assertMultiSelectAnswer(prompt, selected);
      return selected;
    },
  };
}
