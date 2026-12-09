import type { CommandOutput, CommandProgress, CommandProgressOptions } from './command_io.ts';

/** The current message and total of a progress indicator. */
export interface CommandProgressState {
  message: string;
  /** `null` when the total is unknown. */
  total: number | null;
}

/** The handlers that receive progress indicator updates and stop messages. */
export interface CommandProgressHandlers {
  /** Receives the count and the indicator's current message and total. */
  update(current: number, state: CommandProgressState): void;
  stop(message: string): void;
}

/**
 * Creates a progress indicator that retains its message and total when an
 * update omits either value.
 */
export function createCommandProgress(
  message: string,
  options: CommandProgressOptions | undefined,
  handlers: CommandProgressHandlers,
): CommandProgress {
  const state: CommandProgressState = { message, total: options?.total ?? null };
  return {
    update: (current, update) => {
      state.message = update?.message ?? state.message;
      state.total = update?.total ?? state.total;
      handlers.update(current, { ...state });
    },
    stop: (closing) => handlers.stop(closing),
  };
}

/**
 * An event that reports a progress indicator of a command run. `progress`
 * starts an indicator with its total, or `null` when the total is unknown.
 * `progress_update` reports the count, total, and message after an update, and
 * `progress_done` reports the closing message. `id` numbers the run's
 * indicators from `1`.
 */
export type CommandProgressEvent =
  | { progress: { id: number; message: string; total: number | null } }
  | { progress_update: { id: number; current: number; total: number | null; message: string } }
  | { progress_done: { id: number; message: string } };

/**
 * Returns a {@link CommandOutput.progress} function that numbers each
 * indicator it starts and sends the indicator's start, updates, and stop to
 * `emit`.
 */
export function createProgressEvents(
  emit: (event: CommandProgressEvent) => void,
): CommandOutput['progress'] {
  let progressIDs = 0;
  return (message, options) => {
    const id = ++progressIDs;
    emit({ progress: { id, message, total: options?.total ?? null } });
    return createCommandProgress(message, options, {
      update: (current, state) => emit({ progress_update: { id, current, ...state } }),
      stop: (closing) => emit({ progress_done: { id, message: closing } }),
    });
  };
}
