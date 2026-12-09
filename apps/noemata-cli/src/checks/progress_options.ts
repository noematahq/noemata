/** How validation reports progress: see `startCheckProgress` in `progress.ts`. */
export interface ProgressOptions {
  mode: 'spinner' | 'lines';
  /** `--more-progress`: start lines and per-item detail in `lines` mode. */
  more: boolean;
}

/**
 * Parse `--progress <spinner|lines>` and `--more-progress`. Without
 * `--progress` the mode is `spinner` on a TTY and `lines` otherwise, where
 * spinner redraws would be escape-code noise. `--more-progress` only adds
 * detail to lines, so it selects `lines` unless `--progress spinner` is given,
 * which it rejects.
 */
export function parseProgress(
  input: string | undefined,
  more: boolean,
  isTTY: boolean,
): ProgressOptions {
  if (input !== undefined && input !== 'spinner' && input !== 'lines') {
    throw new Error(`--progress must be spinner or lines, got: ${input}`);
  }
  if (more && input === 'spinner') {
    throw new Error(
      '--more-progress prints lines, so it cannot be combined with --progress spinner',
    );
  }
  return { mode: input ?? (isTTY && !more ? 'spinner' : 'lines'), more };
}
