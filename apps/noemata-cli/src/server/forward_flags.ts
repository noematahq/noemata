import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';

/**
 * Re-emit the flags in {@link options} that the user actually passed, in the
 * `--flag` / `--no-flag` spelling the receiving command parses.
 *
 * Values still at their declared default are dropped rather than spelled out,
 * so a tri-state flag that was not passed keeps meaning "not passed" in the
 * receiving command.
 *
 * String options are ignored — every flag worth forwarding here is a boolean,
 * and the caller passes the ones that aren't (`--project`) itself.
 *
 * Only for flags whose default is the same on both sides.
 */
export function forwardFlags(
  options: RunOptionsConfig,
  values: Readonly<Record<string, boolean | string | undefined>>,
): string[] {
  return Object.entries(options).flatMap(([name, option]) => {
    const value = values[name];
    if (typeof value !== 'boolean' || value === option.default) {
      return [];
    }
    return [value ? `--${name}` : `--no-${name}`];
  });
}
