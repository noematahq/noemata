import { of } from 'rxjs';
import type { CommandRunner } from './command_runner.ts';

/** A command a preview run would have started. */
export interface CommandPreview {
  command: string;
  args: Record<string, unknown>;
}

/**
 * Reports each command a preview run would start without running it. Each run
 * completes at once with an `undefined` outcome.
 */
export function createPreviewCommandRunner(
  report: (preview: CommandPreview) => void,
): CommandRunner {
  return {
    run: (command, args) => {
      report({ command, args });
      return of({ outcome: undefined });
    },
  };
}
