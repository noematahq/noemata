import {
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import {
  runPhasedCommand,
  type CommandOperations,
  type PhasedCommand,
} from '@noemata/commands/command_phases.ts';
import { onAbort } from '@noemata/std/abort.ts';
import {
  CommandRunTranscript,
  runInTranscript,
  type CommandPromptAnswer,
  type CommandPromptRecord,
  type CommandRunSnapshot,
} from './command_run_transcript.ts';

/** How a run ended: the command result, its error, or `null` after cancellation. */
export type CommandRunOutcome<T> = { value: T } | { error: unknown } | null;

/** State and actions the flyout uses to display and control a command run. */
export interface CommandRunView {
  subscribe(listener: () => void): () => void;
  getSnapshot(): CommandRunSnapshot;
  answer(id: number, answer: CommandPromptAnswer): void;
  cancel(): void;
  answerOf(id: number): CommandPromptAnswer | null;
  canChange(id: number): boolean;
  change(id: number, answer: CommandPromptAnswer): void;
}

/** Transcript and abort controller for one attempt. */
interface Attempt {
  transcript: CommandRunTranscript;
  controller: AbortController;
  unsubscribe(): void;
}

/**
 * Runs a command in the browser and lets the user change answers while the
 * command asks questions. Changing an answer aborts the current attempt and
 * starts the question phase again. The run remembers answers by question
 * across attempts. Earlier questions reuse their answers; later questions
 * appear with remembered answers filled in. Questions on a newly selected
 * branch start empty, and switching back restores their earlier answers.
 *
 * Answers can no longer change once the command commits. Aborting `signal`
 * aborts the current attempt.
 */
export class CommandRun<O, R, W, T> implements CommandRunView {
  readonly #command: PhasedCommand<O, R, W, T>;
  readonly #args: O;
  readonly #operations: CommandOperations<R, W>;
  readonly #signal: AbortSignal;
  readonly #listeners = new Set<() => void>();
  /** Latest answer for each question across attempts. */
  readonly #remembered = new Map<string, CommandPromptAnswer>();
  readonly #settled: Promise<CommandRunOutcome<T>>;
  readonly #resolveSettled: (outcome: CommandRunOutcome<T>) => void;
  readonly #stopListening: () => void;
  #attempt: Attempt;

  constructor(
    command: PhasedCommand<O, R, W, T>,
    args: O,
    operations: CommandOperations<R, W>,
    signal: AbortSignal,
  ) {
    this.#command = command;
    this.#args = args;
    this.#operations = operations;
    this.#signal = signal;
    let resolveSettled: (outcome: CommandRunOutcome<T>) => void = () => {};
    this.#settled = new Promise((resolve) => {
      resolveSettled = resolve;
    });
    this.#resolveSettled = resolveSettled;
    this.#attempt = this.#start(null);
    this.#stopListening = onAbort(signal, () => this.#attempt.controller.abort(signal.reason));
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };

  readonly getSnapshot = (): CommandRunSnapshot => this.#attempt.transcript.getSnapshot();

  /** Resolves when the run ends: with the result, the error, or `null` after cancellation. */
  settled(): Promise<CommandRunOutcome<T>> {
    return this.#settled;
  }

  /** Answers the pending prompt `id`; see {@link CommandRunTranscript.answer}. */
  answer(id: number, answer: CommandPromptAnswer): void {
    this.#attempt.transcript.answer(id, answer);
  }

  /** Cancels the pending prompt, which ends the run as cancelled. */
  cancel(): void {
    this.#attempt.transcript.cancel();
  }

  /** The answer the user gave to prompt `id`, or `null` when it has none. */
  answerOf(id: number): CommandPromptAnswer | null {
    return this.#record(id)?.answer ?? null;
  }

  /** Whether the answer to prompt `id` can still change: the command has not started committing. */
  canChange(id: number): boolean {
    return 'asking' in this.getSnapshot().status && this.#record(id) !== null;
  }

  /**
   * Replaces the answer to prompt `id` and starts the question phase again.
   * Throws `CommandInputError` when the answer can no longer change.
   */
  change(id: number, answer: CommandPromptAnswer): void {
    const record = this.#record(id);
    if (record === null || !('asking' in this.getSnapshot().status)) {
      throw new CommandInputError('This answer can no longer change.');
    }
    this.#remember();
    this.#remembered.set(record.key, answer);
    this.#attempt.unsubscribe();
    this.#attempt.controller.abort();
    this.#attempt = this.#start(record.key);
    this.#notify();
  }

  #record(id: number): CommandPromptRecord | null {
    return this.#attempt.transcript.answered().find((record) => record.id === id) ?? null;
  }

  /** Adds the current attempt's answers to the remembered answers. */
  #remember(): void {
    for (const { key, answer } of this.#attempt.transcript.answered()) {
      this.#remembered.set(key, answer);
    }
  }

  #start(through: string | null): Attempt {
    const controller = new AbortController();
    const { signal } = controller;
    const transcript = new CommandRunTranscript(signal, {
      remembered: new Map(this.#remembered),
      through,
    });
    const unsubscribe = transcript.subscribe(() => this.#notify());
    if (this.#signal.aborted) {
      controller.abort(this.#signal.reason);
    }
    const attempt: Attempt = { transcript, controller, unsubscribe };
    void runInTranscript(transcript, async (io) => {
      try {
        const value = await runPhasedCommand(this.#command, {
          args: this.#args,
          io,
          signal,
          operations: this.#operations,
          onCommit: () => transcript.commit(),
        });
        this.#settle(attempt, { value });
      } catch (error) {
        this.#settle(attempt, signal.aborted || CommandCancelledError.is(error) ? null : { error });
        throw error;
      }
    });
    return attempt;
  }

  /** Ends the run with `outcome` unless a changed answer replaced `attempt`. */
  #settle(attempt: Attempt, outcome: CommandRunOutcome<T>): void {
    if (attempt !== this.#attempt) {
      return;
    }
    this.#stopListening();
    this.#resolveSettled(outcome);
  }

  #notify(): void {
    for (const listener of this.#listeners) {
      listener();
    }
  }
}
