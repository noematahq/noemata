import * as clack from '@clack/prompts';
import { statusLine } from './status.ts';

/** Updates the progress detail shown by {@link runPhase}. */
export interface Phase {
  /** Shows `detail`, e.g. the images being pulled, after the phase title. */
  detail(detail: string): void;
}

export interface PhaseOptions {
  /** Show an updating spinner; otherwise print plain lines. */
  readonly live: boolean;
  /** Phase label, such as `Waiting for ClickHouse`. */
  readonly title: string;
  /** The line printed when `work` resolves, without the elapsed time. */
  readonly done: string;
}

/** How often a phase without a spinner prints a changed detail. */
const PLAIN_DETAIL_INTERVAL_MS = 30_000;

/**
 * Runs one startup phase, showing its label, latest detail, and elapsed time.
 * Shows a failure mark and rethrows when `work` rejects.
 */
export async function runPhase<T>(
  options: PhaseOptions,
  work: (phase: Phase) => Promise<T>,
): Promise<T> {
  const startedAt = Date.now();
  const elapsed = () => formatElapsed(Date.now() - startedAt);
  const spinner = options.live && process.stdout.isTTY && !clack.isCI() ? clack.spinner() : null;
  let detail = '';
  let printedAt = startedAt;
  const render = () =>
    statusLine(
      `${options.title}${detail === '' ? '' : `: ${detail}`} (${elapsed()})`,
      process.stdout.columns || 80,
    );
  // Refreshes the elapsed time between detail updates.
  const timer = spinner === null ? null : setInterval(() => spinner.message(render()), 1_000);
  if (spinner === null) {
    clack.log.step(`${options.title}…`);
  } else {
    spinner.start(render());
  }
  const phase: Phase = {
    detail(next) {
      if (next === detail) {
        return;
      }
      detail = next;
      if (spinner !== null) {
        spinner.message(render());
      } else if (Date.now() - printedAt >= PLAIN_DETAIL_INTERVAL_MS) {
        printedAt = Date.now();
        clack.log.info(render());
      }
    },
  };
  try {
    const result = await work(phase);
    const line = `${options.done} (${elapsed()})`;
    if (spinner === null) {
      clack.log.success(line);
    } else {
      spinner.stop(line);
    }
    return result;
  } catch (error) {
    if (spinner === null) {
      clack.log.error(`${options.title} failed (${elapsed()})`);
    } else {
      spinner.error(`${options.title} failed (${elapsed()})`);
    }
    throw error;
  } finally {
    if (timer !== null) {
      clearInterval(timer);
    }
  }
}

/** Formats a duration as `7s` or `1m05s`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.round(ms / 1_000);
  if (seconds < 60) {
    return `${seconds}s`;
  }
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, '0')}s`;
}
