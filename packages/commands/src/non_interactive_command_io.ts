import { CommandAbortedError } from './command_errors.ts';
import type { CommandIO, CommandOutput, NonInteractiveAnswer, SecretPrompt } from './command_io.ts';
import {
  assertMultiSelectAnswer,
  assertSelectAnswer,
  checkedAnswer,
  datePromptError,
  durationPromptError,
  numberPromptError,
  stringPromptError,
} from './prompt_validation.ts';

/** Creates command IO using validated unattended answers and the command's lifetime. */
export function createNonInteractiveCommandIO(
  output: CommandOutput,
  signal: AbortSignal,
): CommandIO {
  const answer = <T>(choice: NonInteractiveAnswer<T>): T => {
    signal.throwIfAborted();
    if ('abort' in choice) {
      throw new CommandAbortedError(choice.abort);
    }
    return choice.answer;
  };
  const checked = <T>(value: T, error: string | null): T => checkedAnswer(signal, value, error);
  const stringAnswer = async (prompt: SecretPrompt): Promise<string> => {
    const value = answer(prompt.nonInteractive);
    return checked(value, stringPromptError(prompt, value));
  };
  return {
    mode: 'non-interactive',
    intro: (title) => output.intro(title),
    outro: (message) => output.outro(message),
    note: (message, title) => output.note(message, title),
    log: (level, message) => output.log(level, message),
    progress: (message, options) => output.progress(message, options),
    select: async (prompt) => {
      const value = answer(prompt.nonInteractive);
      assertSelectAnswer(prompt, value);
      return value;
    },
    confirm: async (prompt) => answer(prompt.nonInteractive),
    text: stringAnswer,
    secret: stringAnswer,
    number: async (prompt) => {
      const value = answer(prompt.nonInteractive);
      return checked(value, numberPromptError(prompt, value));
    },
    date: async (prompt) => {
      const value = answer(prompt.nonInteractive);
      return checked(value, datePromptError(value));
    },
    duration: async (prompt) => {
      const value = answer(prompt.nonInteractive);
      return checked(value, durationPromptError(value));
    },
    multiselect: async (prompt) => {
      const values = answer(prompt.nonInteractive);
      assertMultiSelectAnswer(prompt, values);
      return [...values];
    },
  };
}
