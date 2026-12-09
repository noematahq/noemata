import type { Duration } from '@noemata/std/duration.ts';
import type { ISODate } from '@noemata/std/iso_date.ts';

/**
 * Whether a caller can answer a prompt. The CLI uses `interactive` mode when
 * it runs on a TTY. The server and workflows use `non-interactive` mode.
 */
export type CommandMode = 'interactive' | 'non-interactive';

export type CommandLogLevel = 'info' | 'step' | 'warn' | 'error';

/** The options of {@link CommandOutput.progress}. */
export interface CommandProgressOptions {
  /** The number of items the work covers, when known. */
  total?: number;
}

/** Values to replace when updating a progress indicator. */
export interface CommandProgressUpdate {
  /** The number of items the work covers. Omit to keep the current total. */
  total?: number;
  /** The indicator's message. Omit to keep the current message. */
  message?: string;
}

/** A running progress indicator, started by {@link CommandIO.progress}. */
export interface CommandProgress {
  /** Reports how many items are done. */
  update(current: number, options?: CommandProgressUpdate): void;
  /** Ends the indicator with a closing message. */
  stop(message: string): void;
}

/**
 * The answer to use when nobody can answer a prompt. The answer can be a fixed
 * value, usually chosen by a flag, or an abort with a message that tells the
 * caller which flag to pass.
 */
export type NonInteractiveAnswer<T> = { answer: T } | { abort: string };

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  hint?: string;
}

export interface SelectPrompt<T extends string> {
  message: string;
  options: SelectOption<T>[];
  initialValue?: T;
  nonInteractive: NonInteractiveAnswer<T>;
}

export interface ConfirmPrompt {
  message: string;
  initialValue?: boolean;
  nonInteractive: NonInteractiveAnswer<boolean>;
}

/** String validation returns a message or null; messages must not include secret values. */
export type StringPromptValidator = (value: string) => string | null;

export interface SecretPrompt {
  message: string;
  /** Whether an empty string is rejected. Defaults to false. */
  required?: boolean;
  validate?: StringPromptValidator;
  nonInteractive: NonInteractiveAnswer<string>;
}

export interface TextPrompt extends SecretPrompt {
  /** Editable starting value for interactive input; does not supply an unattended answer. */
  initialValue?: string;
  placeholder?: string;
}

export interface NumberPrompt {
  message: string;
  initialValue?: number;
  /** Inclusive lower bound. */
  minimum?: number;
  /** Inclusive upper bound. */
  maximum?: number;
  /** Whether only integers are accepted. Defaults to false. */
  integer?: boolean;
  nonInteractive: NonInteractiveAnswer<number>;
}

export interface DatePrompt {
  message: string;
  initialValue?: ISODate;
  placeholder?: string;
  nonInteractive: NonInteractiveAnswer<ISODate>;
}

export interface DurationPrompt {
  message: string;
  initialValue?: Duration;
  placeholder?: string;
  nonInteractive: NonInteractiveAnswer<Duration>;
}

export interface MultiSelectPrompt<T extends string> {
  message: string;
  options: SelectOption<T>[];
  initialValues?: T[];
  /** Whether at least one option must be selected. Defaults to false. */
  required?: boolean;
  nonInteractive: NonInteractiveAnswer<T[]>;
}

/** The output a command writes, excluding prompts. */
export interface CommandOutput {
  /** Opens the command's output with a title. */
  intro(title: string): void;
  /** Closes the command's output with a final message. */
  outro(message: string): void;
  /** Writes a titled block of text, such as a summary before a confirmation. */
  note(message: string, title: string): void;
  log(level: CommandLogLevel, message: string): void;
  progress(message: string, options?: CommandProgressOptions): CommandProgress;
}

/**
 * The input and output that a command exchanges with its caller. The CLI
 * implements this interface with terminal output and prompts. The server
 * emits an event on the run's stream for each method call.
 *
 * Prompts throw `CommandAbortedError` for an unattended abort answer and
 * `CommandCancelledError` for interactive cancellation. Invalid unattended
 * answers throw `CommandInputError`. Every adapter is bound to a command signal.
 */
export interface CommandIO extends CommandOutput {
  readonly mode: CommandMode;
  select<T extends string>(prompt: SelectPrompt<T>): Promise<T>;
  confirm(prompt: ConfirmPrompt): Promise<boolean>;
  text(prompt: TextPrompt): Promise<string>;
  secret(prompt: SecretPrompt): Promise<string>;
  /** Returns a finite number within the prompt's bounds. */
  number(prompt: NumberPrompt): Promise<number>;
  /** Returns the validated answer unchanged; see {@link ISODate} for accepted forms. */
  date(prompt: DatePrompt): Promise<ISODate>;
  /** Returns the validated answer unchanged; see {@link Duration} for the accepted form. */
  duration(prompt: DurationPrompt): Promise<Duration>;
  multiselect<T extends string>(prompt: MultiSelectPrompt<T>): Promise<T[]>;
}
