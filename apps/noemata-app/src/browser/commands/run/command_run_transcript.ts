import type {
  CommandIO,
  CommandLogLevel,
  CommandProgress,
  CommandProgressOptions,
  CommandProgressUpdate,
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
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import {
  assertMultiSelectAnswer,
  checkedAnswer,
  datePromptError,
  durationPromptError,
  numberPromptError,
  stringPromptError,
} from '@noemata/commands/prompt_validation.ts';
import { isAbortError } from '@noemata/std/abort.ts';
import type { Duration } from '@noemata/std/duration.ts';
import type { ISODate } from '@noemata/std/iso_date.ts';

/** A command prompt and its kind. Option values use the `string` type. */
export type CommandPromptRequest =
  | { select: SelectPrompt<string> }
  | { confirm: ConfirmPrompt }
  | { text: TextPrompt }
  | { secret: SecretPrompt }
  | { number: NumberPrompt }
  | { date: DatePrompt }
  | { duration: DurationPrompt }
  | { multiselect: MultiSelectPrompt<string> };

/** An answer matching the kind of a {@link CommandPromptRequest}. */
export type CommandPromptAnswer =
  | { select: string }
  | { confirm: boolean }
  | { text: string }
  | { secret: string }
  | { number: number }
  | { date: ISODate }
  | { duration: Duration }
  | { multiselect: string[] };

/** The current state of a prompt. */
export type CommandPromptState =
  | {
      pending: {
        /** The answer the form starts with: the remembered answer to the same question, if any. */
        draft: CommandPromptAnswer | null;
      };
    }
  | {
      answered: {
        /** The answer as the transcript shows it. A secret answer shows as a mask. */
        display: string;
      };
    }
  | { cancelled: Record<string, never> };

/** Current progress values and an optional message set when progress stops. */
export interface CommandRunProgressState {
  message: string;
  current: number;
  total: number | null;
  stopped: string | null;
}

/** One command output item, in the order it was written. */
export type CommandRunContent =
  | { intro: { title: string } }
  | { outro: { message: string } }
  | { note: { title: string; message: string } }
  | { log: { level: CommandLogLevel; message: string } }
  | { progress: CommandRunProgressState }
  | { prompt: { request: CommandPromptRequest; state: CommandPromptState } };

export interface CommandRunEntry {
  /** Entry ID, stable within the transcript. */
  id: number;
  content: CommandRunContent;
}

/**
 * The run's phase and how it ended. While `asking`, the command asks its
 * questions and reads; answers can still change. While `committing`, it applies
 * the answers and can no longer ask.
 */
export type CommandRunStatus =
  | { asking: Record<string, never> }
  | { committing: Record<string, never> }
  | { succeeded: Record<string, never> }
  | { failed: { message: string } }
  | { cancelled: Record<string, never> };

export interface CommandRunSnapshot {
  entries: readonly CommandRunEntry[];
  status: CommandRunStatus;
}

/**
 * Answers from earlier attempts of a run, by question (see {@link promptKey}).
 * Prompts up to and including the question `through` take their remembered
 * answer without asking; later prompts are asked with it filled in. `through`
 * is `null` on the first attempt, which asks every prompt.
 */
export interface CommandReplay {
  remembered: ReadonlyMap<string, CommandPromptAnswer>;
  through: string | null;
}

/** An answered prompt, its question key, and the answer the UI gave. */
export interface CommandPromptRecord {
  id: number;
  key: string;
  answer: CommandPromptAnswer;
}

/** The settled value of a prompt and how the transcript shows it. */
interface Accepted<T> {
  value: T;
  display: string;
}

/** The pending prompt's callbacks; `answer` validates and settles the command's promise. */
interface PendingPrompt {
  id: number;
  answer(answer: CommandPromptAnswer): void;
  cancel(reason: unknown): void;
}

const EMPTY = {};
const SECRET_MASK = '••••••••';

/**
 * Records a command run as entries and implements interactive
 * {@link CommandIO}. Each prompt appends a pending entry that the UI can
 * answer or cancel. Snapshots are immutable for `useSyncExternalStore`.
 *
 * Only one prompt can be pending at a time. Aborting `signal` cancels the
 * pending prompt with its reason. {@link commit} ends the questions: a prompt
 * after it throws `CommandInputError`.
 */
export class CommandRunTranscript {
  readonly io: CommandIO;
  #snapshot: CommandRunSnapshot = { entries: [], status: { asking: EMPTY } };
  #listeners = new Set<() => void>();
  #nextId = 0;
  #pending: PendingPrompt | null = null;
  #signal: AbortSignal;
  #replay: CommandReplay;
  /** Whether prompts still take remembered answers without asking. */
  #replaying: boolean;
  /** How often each question was asked so far, for {@link promptKey}. */
  #asked = new Map<string, number>();
  /** Prompt answers by entry ID; kept out of snapshots so secret values are not rendered. */
  #answers = new Map<number, CommandPromptRecord>();

  constructor(signal: AbortSignal, replay: CommandReplay) {
    this.#signal = signal;
    this.#replay = replay;
    this.#replaying = replay.through !== null;
    signal.addEventListener('abort', this.#onAbort, { once: true });
    this.io = new TranscriptCommandIO(this);
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): CommandRunSnapshot => this.#snapshot;

  /**
   * Answers the pending prompt `id`. Throws `CommandInputError` when the
   * answer is invalid; the prompt then stays pending.
   */
  answer(id: number, answer: CommandPromptAnswer): void {
    const pending = this.#pending;
    if (pending === null || pending.id !== id) {
      throw new CommandInputError('The prompt is no longer pending.');
    }
    pending.answer(answer);
  }

  /** Cancels the pending prompt and rejects its command promise with `CommandCancelledError`. */
  cancel(): void {
    this.#pending?.cancel(new CommandCancelledError());
  }

  /** The answered prompts in the order the command asked them. */
  answered(): CommandPromptRecord[] {
    return [...this.#answers.values()];
  }

  /** Ends the questions. Answers can no longer change, and the command can no longer ask. */
  commit(): void {
    this.#publish({ ...this.#snapshot, status: { committing: EMPTY } });
  }

  /** Records how the run ended. */
  finish(status: Exclude<CommandRunStatus, { asking: unknown } | { committing: unknown }>): void {
    this.#signal.removeEventListener('abort', this.#onAbort);
    this.#publish({ ...this.#snapshot, status });
  }

  /** Throws if the signal is aborted or `error` is non-null; otherwise returns `value`. */
  checked<T>(value: T, error: string | null): T {
    return checkedAnswer(this.#signal, value, error);
  }

  /** Appends `content` and returns its entry ID. */
  append(content: CommandRunContent): number {
    const id = this.#nextId++;
    this.#publish({ ...this.#snapshot, entries: [...this.#snapshot.entries, { id, content }] });
    return id;
  }

  /** Replaces the content of entry `id`. */
  replace(id: number, change: (content: CommandRunContent) => CommandRunContent): void {
    this.#publish({
      ...this.#snapshot,
      entries: this.#snapshot.entries.map((entry) =>
        entry.id === id ? { id, content: change(entry.content) } : entry,
      ),
    });
  }

  /**
   * Appends a pending prompt and resolves with the value `accept` derives from
   * the UI's answer. If `accept` rejects an answer, the prompt stays pending.
   */
  ask<T>(
    request: CommandPromptRequest,
    accept: (answer: CommandPromptAnswer) => Accepted<T>,
  ): Promise<T> {
    this.#signal.throwIfAborted();
    // `runPhasedCommand` rejects prompts after commit starts; this rejects prompts after the run ends.
    if (!('asking' in this.#snapshot.status)) {
      return Promise.reject(new CommandInputError('The command run no longer asks questions.'));
    }
    if (this.#pending !== null) {
      return Promise.reject(new CommandInputError('Another prompt is already active.'));
    }
    const key = this.#keyOf(request);
    const remembered = this.#replay.remembered.get(key) ?? null;
    if (this.#replaying) {
      // A question without a remembered answer ends the replay; so does the changed question.
      this.#replaying = remembered !== null && key !== this.#replay.through;
      const accepted = remembered === null ? null : tryAccept(accept, remembered);
      if (remembered !== null && accepted !== null) {
        const id = this.append({
          prompt: { request, state: { answered: { display: accepted.display } } },
        });
        this.#answers.set(id, { id, key, answer: remembered });
        return Promise.resolve(accepted.value);
      }
      this.#replaying = false;
    }
    const id = this.append({ prompt: { request, state: { pending: { draft: remembered } } } });
    return new Promise<T>((resolve, reject) => {
      this.#pending = {
        id,
        answer: (answer) => {
          const { value, display } = accept(answer);
          this.#pending = null;
          this.#answers.set(id, { id, key, answer });
          this.#settle(id, { answered: { display } });
          resolve(value);
        },
        cancel: (reason) => {
          this.#pending = null;
          this.#settle(id, { cancelled: EMPTY });
          reject(reason);
        },
      };
    });
  }

  readonly #onAbort = () => {
    this.#pending?.cancel(this.#signal.reason);
  };

  /** The key of `request`, counting how often the command asked the same question in this attempt. */
  #keyOf(request: CommandPromptRequest): string {
    const question = promptKey(request, 0);
    const occurrence = this.#asked.get(question) ?? 0;
    this.#asked.set(question, occurrence + 1);
    return promptKey(request, occurrence);
  }

  #settle(id: number, state: CommandPromptState): void {
    this.replace(id, (content) =>
      'prompt' in content ? { prompt: { ...content.prompt, state } } : content,
    );
  }

  #publish(snapshot: CommandRunSnapshot): void {
    this.#snapshot = snapshot;
    for (const listener of this.#listeners) {
      listener();
    }
  }
}

/** Returns the accepted answer, or `null` when the prompt refuses it. */
function tryAccept<T>(
  accept: (answer: CommandPromptAnswer) => Accepted<T>,
  answer: CommandPromptAnswer,
): Accepted<T> | null {
  try {
    return accept(answer);
  } catch (error) {
    if (CommandInputError.is(error)) {
      return null;
    }
    throw error;
  }
}

const PROMPT_KINDS = [
  'select',
  'confirm',
  'text',
  'secret',
  'number',
  'date',
  'duration',
  'multiselect',
] as const;

/** The kind of `request`, such as `select`. */
function promptKind(request: CommandPromptRequest): (typeof PROMPT_KINDS)[number] {
  const kind = PROMPT_KINDS.find((candidate) => candidate in request);
  if (kind === undefined) {
    throw new CommandInputError('Unknown prompt kind.');
  }
  return kind;
}

/**
 * Identifies a question across attempts of a run: its kind, its message, and
 * how many times the command asked the same question before it in the
 * attempt. A question whose wording depends on an earlier answer gets a new
 * key when that answer changes.
 */
function promptKey(request: CommandPromptRequest, occurrence: number): string {
  return JSON.stringify([promptKind(request), promptMessage(request), occurrence]);
}

/** The question a prompt asks. */
export function promptMessage(request: CommandPromptRequest): string {
  if ('select' in request) {
    return request.select.message;
  }
  if ('confirm' in request) {
    return request.confirm.message;
  }
  if ('text' in request) {
    return request.text.message;
  }
  if ('secret' in request) {
    return request.secret.message;
  }
  if ('number' in request) {
    return request.number.message;
  }
  if ('date' in request) {
    return request.date.message;
  }
  if ('duration' in request) {
    return request.duration.message;
  }
  return request.multiselect.message;
}

/** The {@link CommandIO} of a {@link CommandRunTranscript}. */
class TranscriptCommandIO implements CommandIO {
  readonly mode = 'interactive';
  readonly #run: CommandRunTranscript;

  constructor(run: CommandRunTranscript) {
    this.#run = run;
  }

  intro(title: string): void {
    this.#run.append({ intro: { title } });
  }

  outro(message: string): void {
    this.#run.append({ outro: { message } });
  }

  note(message: string, title: string): void {
    this.#run.append({ note: { title, message } });
  }

  log(level: CommandLogLevel, message: string): void {
    this.#run.append({ log: { level, message } });
  }

  progress(message: string, options?: CommandProgressOptions): CommandProgress {
    const run = this.#run;
    const id = run.append({
      progress: { message, current: 0, total: options?.total ?? null, stopped: null },
    });
    const change = (next: (state: CommandRunProgressState) => CommandRunProgressState) =>
      run.replace(id, (content) =>
        'progress' in content ? { progress: next(content.progress) } : content,
      );
    return {
      update: (current: number, update?: CommandProgressUpdate) =>
        change((state) => ({
          ...state,
          current,
          total: update?.total ?? state.total,
          message: update?.message ?? state.message,
        })),
      stop: (stopped: string) => change((state) => ({ ...state, stopped })),
    };
  }

  select<T extends string>(prompt: SelectPrompt<T>): Promise<T> {
    if (prompt.options.length === 0) {
      return Promise.reject(
        new CommandInputError('A selection prompt requires at least one option.'),
      );
    }
    return this.#run.ask({ select: prompt }, (answer) => {
      if (!('select' in answer)) {
        throw wrongKind('select');
      }
      const option = findOption(prompt.options, answer.select);
      if (option === undefined) {
        throw new CommandInputError('Select one of the offered options.');
      }
      return { value: option.value, display: option.label };
    });
  }

  confirm(prompt: ConfirmPrompt): Promise<boolean> {
    return this.#run.ask({ confirm: prompt }, (answer) => {
      if (!('confirm' in answer)) {
        throw wrongKind('confirm');
      }
      return { value: answer.confirm, display: answer.confirm ? 'Yes' : 'No' };
    });
  }

  text(prompt: TextPrompt): Promise<string> {
    return this.#run.ask({ text: prompt }, (answer) => {
      if (!('text' in answer)) {
        throw wrongKind('text');
      }
      const value = this.#run.checked(answer.text, stringPromptError(prompt, answer.text));
      return { value, display: value };
    });
  }

  secret(prompt: SecretPrompt): Promise<string> {
    return this.#run.ask({ secret: prompt }, (answer) => {
      if (!('secret' in answer)) {
        throw wrongKind('secret');
      }
      const value = this.#run.checked(answer.secret, stringPromptError(prompt, answer.secret));
      return { value, display: SECRET_MASK };
    });
  }

  number(prompt: NumberPrompt): Promise<number> {
    return this.#run.ask({ number: prompt }, (answer) => {
      if (!('number' in answer)) {
        throw wrongKind('number');
      }
      const value = this.#run.checked(answer.number, numberPromptError(prompt, answer.number));
      return { value, display: String(value) };
    });
  }

  date(prompt: DatePrompt): Promise<ISODate> {
    return this.#run.ask({ date: prompt }, (answer) => {
      if (!('date' in answer)) {
        throw wrongKind('date');
      }
      const value = this.#run.checked(answer.date, datePromptError(answer.date));
      return { value, display: value };
    });
  }

  duration(prompt: DurationPrompt): Promise<Duration> {
    return this.#run.ask({ duration: prompt }, (answer) => {
      if (!('duration' in answer)) {
        throw wrongKind('duration');
      }
      const value = this.#run.checked(answer.duration, durationPromptError(answer.duration));
      return { value, display: value };
    });
  }

  multiselect<T extends string>(prompt: MultiSelectPrompt<T>): Promise<T[]> {
    return this.#run.ask({ multiselect: prompt }, (answer) => {
      if (!('multiselect' in answer)) {
        throw wrongKind('multiselect');
      }
      const options = answer.multiselect.map((value) => {
        const option = findOption(prompt.options, value);
        if (option === undefined) {
          throw new CommandInputError('Select values from the offered options.');
        }
        return option;
      });
      const values = options.map((option) => option.value);
      assertMultiSelectAnswer(prompt, values);
      return {
        value: values,
        display: options.length === 0 ? 'None' : options.map((option) => option.label).join(', '),
      };
    });
  }
}

function wrongKind(kind: string): CommandInputError {
  return new CommandInputError(`Expected a ${kind} answer.`);
}

/** Finds an option by value while preserving its type. */
function findOption<T extends string>(
  options: SelectOption<T>[],
  value: string,
): SelectOption<T> | undefined {
  return options.find((option) => option.value === value);
}

/**
 * Runs `command` with the transcript's IO and records its result. A cancelled
 * prompt or aborted signal marks the run as cancelled.
 */
export async function runInTranscript(
  transcript: CommandRunTranscript,
  command: (io: CommandIO) => Promise<void>,
): Promise<void> {
  try {
    await command(transcript.io);
    transcript.finish({ succeeded: EMPTY });
  } catch (error) {
    if (CommandCancelledError.is(error) || isAbortError(error)) {
      transcript.finish({ cancelled: EMPTY });
      return;
    }
    transcript.finish({
      failed: { message: error instanceof Error ? error.message : String(error) },
    });
  }
}
