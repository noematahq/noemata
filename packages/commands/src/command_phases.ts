import type { CommandContext } from './command.ts';
import type {
  CommandIO,
  CommandOutput,
  ConfirmPrompt,
  DatePrompt,
  DurationPrompt,
  MultiSelectPrompt,
  NumberPrompt,
  SecretPrompt,
  SelectPrompt,
  TextPrompt,
} from './command_io.ts';
import { CommandInputError } from './command_input_errors.ts';

/**
 * Arguments, prompts, and host read operations available while a command asks
 * questions. The question phase cannot write.
 */
export interface CommandQuestions<O, R> {
  args: O;
  io: CommandIO;
  signal: AbortSignal;
  reads: R;
}

/**
 * Output without prompts and host write operations available to a command's
 * commit phase. The commit phase cannot ask questions.
 */
export interface CommandApply<W> {
  output: CommandOutput;
  signal: AbortSignal;
  writes: W;
}

/** Applies the answers and returns the command result. */
export type CommandCommit<W, T> = (apply: CommandApply<W>) => Promise<T>;

/**
 * A question phase returns a commit to apply its answers, or a result when
 * there is nothing to apply, such as a dry run or a refusal.
 */
export type CommandDecision<W, T> = { commit: CommandCommit<W, T> } | { result: T };

/**
 * A command that asks questions and reads before returning a decision. Only
 * the commit receives write operations. Clients can repeat the question phase
 * when the user changes an answer.
 */
export type PhasedCommand<O, R, W, T> = (
  questions: CommandQuestions<O, R>,
) => Promise<CommandDecision<W, T>>;

/** Read and write operations available to the question phase and commit. */
export interface CommandOperations<R, W> {
  reads: R;
  writes: W;
}

/** One run of a phased command. */
export interface PhasedCommandRun<O, R, W> {
  args: O;
  io: CommandIO;
  signal: AbortSignal;
  operations: CommandOperations<R, W>;
  /** Called before a returned commit runs; `null` when the caller does not track phases. */
  onCommit: (() => void) | null;
}

/**
 * Runs `command` once, then runs its commit if the question phase returns one.
 * Prompts through a retained `io` throw `CommandInputError` after the commit
 * starts. The CLI and server use this function; the browser repeats the
 * question phase when the user changes an answer.
 */
export async function runPhasedCommand<O, R, W, T>(
  command: PhasedCommand<O, R, W, T>,
  run: PhasedCommandRun<O, R, W>,
): Promise<T> {
  const io = new QuestionPhaseIO(run.io);
  const decision = await command({
    args: run.args,
    io,
    signal: run.signal,
    reads: run.operations.reads,
  });
  if ('result' in decision) {
    return decision.result;
  }
  io.close();
  run.onCommit?.();
  return decision.commit({ output: io, signal: run.signal, writes: run.operations.writes });
}

/** Creates a registry function that runs `command` with the supplied operations. */
export function phasedRun<O, R, W, T, E, H>(
  command: PhasedCommand<O, R, W, T>,
  operations: CommandOperations<R, W>,
): (context: CommandContext<O, E, H>) => Promise<T> {
  return ({ args, io, signal }) =>
    runPhasedCommand(command, { args, io, signal, operations, onCommit: null });
}

/** Forwards output and prompts to `io`; prompts fail after the question phase closes. */
class QuestionPhaseIO implements CommandIO {
  readonly mode: CommandIO['mode'];
  readonly #io: CommandIO;
  #closed = false;

  constructor(io: CommandIO) {
    this.#io = io;
    this.mode = io.mode;
  }

  /** Ends the question phase; later prompts throw `CommandInputError`. */
  close(): void {
    this.#closed = true;
  }

  intro(title: string): void {
    this.#io.intro(title);
  }

  outro(message: string): void {
    this.#io.outro(message);
  }

  note(message: string, title: string): void {
    this.#io.note(message, title);
  }

  log(...args: Parameters<CommandIO['log']>): void {
    this.#io.log(...args);
  }

  progress(...args: Parameters<CommandIO['progress']>): ReturnType<CommandIO['progress']> {
    return this.#io.progress(...args);
  }

  select<T extends string>(prompt: SelectPrompt<T>): Promise<T> {
    return this.#ask(() => this.#io.select(prompt));
  }

  confirm(prompt: ConfirmPrompt): Promise<boolean> {
    return this.#ask(() => this.#io.confirm(prompt));
  }

  text(prompt: TextPrompt): Promise<string> {
    return this.#ask(() => this.#io.text(prompt));
  }

  secret(prompt: SecretPrompt): Promise<string> {
    return this.#ask(() => this.#io.secret(prompt));
  }

  number(prompt: NumberPrompt): Promise<number> {
    return this.#ask(() => this.#io.number(prompt));
  }

  date(prompt: DatePrompt): ReturnType<CommandIO['date']> {
    return this.#ask(() => this.#io.date(prompt));
  }

  duration(prompt: DurationPrompt): ReturnType<CommandIO['duration']> {
    return this.#ask(() => this.#io.duration(prompt));
  }

  multiselect<T extends string>(prompt: MultiSelectPrompt<T>): Promise<T[]> {
    return this.#ask(() => this.#io.multiselect(prompt));
  }

  async #ask<T>(prompt: () => Promise<T>): Promise<T> {
    if (this.#closed) {
      throw new CommandInputError('A command cannot ask a question after it starts committing.');
    }
    return prompt();
  }
}
