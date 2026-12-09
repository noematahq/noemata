import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';
import type { FrameTestCase } from '@noemata/frames/shared/runner/test_frames.ts';
import { DEFAULT_TEST_MAX_WINDOW_MS } from '@noemata/frames/shared/runner/test_window.ts';
import { parseWorkflowDuration } from '@noemata/frames-schema/workflows/workflow_duration.ts';
import { ROUND_TIMERANGE_FLAG_OPTIONS } from '../util/round_timerange_option.ts';
import { parsePositive } from '../util/flag_parsers.ts';
import { DEFAULT_TEST_CONCURRENCY, type TestConfiguration } from './configuration.ts';

/**
 * Parse `test --window <duration>` into the widest window, in milliseconds,
 * that live testing reads. Absent, the default cap applies: validation
 * checks that queries run, and a short window returns quickly.
 */
export function parseMaxWindow(input: string | undefined): number {
  if (input === undefined) {
    return DEFAULT_TEST_MAX_WINDOW_MS;
  }
  try {
    return parseWorkflowDuration(input);
  } catch {
    throw new Error(`--window must be a duration such as 15m, 1h or 7d, got: ${input}`);
  }
}

/**
 * Parses the concurrency limit shared by frame, workflow, and guide tests.
 */
export function parseConcurrency(input: string | undefined): number {
  return parsePositive(input, '--concurrency', { integer: true }) ?? DEFAULT_TEST_CONCURRENCY;
}

/** Parse repeated `--case '{json}'` flags into validation cases. */
export function parseCases(inputs: readonly string[]): FrameTestCase[] {
  return inputs.map((raw, index) => {
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`--case ${index + 1} is not valid JSON: ${raw}`);
    }
    if (
      parsed === null ||
      typeof parsed !== 'object' ||
      typeof (parsed as { route?: unknown }).route !== 'string'
    ) {
      throw new Error(`--case ${index + 1} must be a JSON object with a "route" string: ${raw}`);
    }
    return parsed as FrameTestCase;
  });
}

/** Flags used only by live tests. */
export const TEST_FLAG_OPTIONS = {
  route: {
    type: 'string',
    multiple: true,
    description:
      "Render only these routes, each under its default state — the id a route is addressed by, '{Param}' segments included ('@claude_code/sessions/{SessionId}/timeline'). Narrows the live render; static validation still covers the workspace. Composes with --files and --case; an id matching no route is an error. Repeatable.",
  },
  case: {
    type: 'string',
    multiple: true,
    description:
      'A JSON state combination to validate, e.g. \'{"route":"services/{ServiceName}","params":{"ServiceName":"checkout"}}\'. Selects its route the way --route does, and that route then renders its cases rather than its default. Repeatable.',
  },
  window: {
    type: 'string',
    description:
      'The widest window live testing reads (e.g. 5m, 1h; default 15m). Each frame, page and workflow keeps the last part of its own window up to this width. A route whose required param has no value in the capped window samples and renders at its full window.',
  },
  concurrency: {
    type: 'string',
    description:
      'Run up to N frame states, workflow previews, or workflow guides in parallel within each phase (default 4). Applies to full, --files, and --changed runs. Escaped errors fail concurrent rendering as suite errors; use 1 to attribute them to a frame.',
  },
  ...ROUND_TIMERANGE_FLAG_OPTIONS,
  triggers: {
    type: 'boolean',
    default: true,
    description:
      'After a page settles, open the drawer each trigger embeds (a table row, waffle cell, timeline event or caption, graph vertex, button or checkbox) for its first datum, one at a time, and report what the drawer renders. Use --no-triggers to render pages as loaded.',
  },
} satisfies RunOptionsConfig;

/** Parses the live-test flags into a configuration independent of file selection. */
export function parseTestConfiguration(values: {
  case?: string[];
  route?: string[];
  window?: string;
  concurrency?: string;
  'round-timerange'?: boolean;
  triggers?: boolean;
}): TestConfiguration {
  return {
    cases: parseCases(values.case ?? []),
    routes: values.route ?? [],
    maxWindowMs: parseMaxWindow(values.window),
    concurrency: parseConcurrency(values.concurrency),
    roundTimerange: values['round-timerange'] ?? true,
    triggers: values.triggers ?? true,
  };
}
