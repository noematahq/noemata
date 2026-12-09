import * as clack from '@clack/prompts';
import { frameOutcomeFailed } from '@noemata/frames/shared/runner/frame_outcome_failed.ts';
import type {
  FrameStateDetail,
  FrameTestEvent,
} from '@noemata/frames/shared/runner/test_frames.ts';
import { statusLine } from '../terminal/status.ts';
import type { WorkflowRunDetail, WorkflowTestEvent } from '../test/test_workflows.ts';
import type { ProgressOptions } from '../checks/progress_options.ts';

/** A running report of how far a validation run has got. */
export interface CheckProgress {
  /** Feed to the frame phase to follow each frame state. */
  onEvent: (event: FrameTestEvent) => void;
  /** Feed to the workflow phase to follow each workflow preview. */
  onWorkflowEvent: (event: WorkflowTestEvent) => void;
  /** Reports guide renders using their workflow ref as the frame id. */
  onGuideEvent: (event: FrameTestEvent) => void;
  /** Print diagnostics above the current status without corrupting its redraw. */
  report: (write: () => void) => void;
  /** Finish the report with a closing line. */
  stop: (message: string) => void;
}

/** How often in-flight items are checked, to redraw the spinner or print a running line. */
const TICK_MS = 1_000;

/** In `lines` mode, an item prints a running line each time it has been in flight this much longer. */
const RUNNING_LINE_MS = 5_000;

type Status = 'ok' | 'FAIL' | 'skip';

interface InFlight {
  /** e.g. `frame @claude_code/tools (case 1)` or `workflow @frames/x.workflows.json#y`. */
  label: string;
  /** e.g. `12/131`. */
  position: string;
  startedAt: number;
  /** Running lines printed so far; the next is due at `(runningLines + 1) * RUNNING_LINE_MS`. */
  runningLines: number;
}

interface Finished {
  item: InFlight;
  status: Status;
  /** `--more-progress` detail; empty without it. */
  detail: string;
}

/** What a mode does with the items the frame and workflow phases report. */
interface Sink {
  report: (write: () => void) => void;
  start: (item: InFlight) => void;
  finish: (finished: Finished) => void;
  tick: () => void;
  stop: (message: string) => void;
}

/**
 * Start reporting progress for an live testing phase.
 *
 * `spinner` redraws one line naming the item that has been in flight longest,
 * its position, its elapsed time, and the failure count. `lines` prints one line
 * per finished item, plus a running line every 5 s for an item still in flight.
 * Every line names its item and position, so lines from overlapping items at
 * `--concurrency > 1` stay readable. `more` adds a start line per item and
 * detail (window, params, timings) on each finished line.
 */
export function startCheckProgress(message: string, options: ProgressOptions): CheckProgress {
  const inFlight = new Map<string, InFlight>();
  let failed = 0;
  const sink =
    options.mode === 'spinner'
      ? spinnerSink(message, inFlight, () => failed)
      : linesSink(message, inFlight, options.more);

  const timer = setInterval(() => sink.tick(), TICK_MS);
  timer.unref();

  const start = (label: string, index: number, total: number) => {
    const item: InFlight = {
      label,
      position: `${index}/${total}`,
      startedAt: performance.now(),
      runningLines: 0,
    };
    inFlight.set(label, item);
    sink.start(item);
  };
  const finish = (label: string, status: Status, detail: () => string) => {
    const item = inFlight.get(label);
    if (item === undefined) {
      return;
    }
    inFlight.delete(label);
    if (status === 'FAIL') {
      failed += 1;
    }
    sink.finish({ item, status, detail: options.more ? detail() : '' });
  };

  /** Reports state events with the supplied kind in each label. */
  const onStateEvent =
    (kind: 'frame' | 'workflow') =>
    (event: FrameTestEvent): void => {
      const progress = 'started' in event ? event.started : event.finished;
      const state = progress.label === 'default' ? '' : ` (${progress.label})`;
      const label = `${kind} ${progress.target}${state}`;
      if ('started' in event) {
        start(label, progress.index, progress.total);
        return;
      }
      const { outcome, detail } = event.finished;
      const status: Status =
        outcome.skipped !== undefined ? 'skip' : frameOutcomeFailed(outcome) ? 'FAIL' : 'ok';
      finish(label, status, () => describeFrameDetail(detail));
    };

  return {
    onEvent: onStateEvent('frame'),
    onGuideEvent: onStateEvent('workflow'),
    onWorkflowEvent: (event) => {
      const progress = 'started' in event ? event.started : event.finished;
      const label = `workflow ${progress.ref}`;
      if ('started' in event) {
        start(label, progress.index, progress.total);
        return;
      }
      const { outcome, detail } = event.finished;
      const status: Status = outcome.skipped !== undefined ? 'skip' : outcome.ok ? 'ok' : 'FAIL';
      finish(label, status, () => describeWorkflowDetail(detail));
    },
    report: sink.report,
    stop: (final) => {
      clearInterval(timer);
      sink.stop(final);
    },
  };
}

/** Redraws one line; off a TTY the redraws are escape-code noise, so `lines` is the default there. */
function spinnerSink(
  message: string,
  inFlight: ReadonlyMap<string, InFlight>,
  failedCount: () => number,
): Sink {
  const spinner = clack.spinner();
  const fit = (text: string) => statusLine(text, process.stdout.columns || 80);
  spinner.start(fit(message));

  const render = () => {
    let oldest: InFlight | undefined;
    for (const item of inFlight.values()) {
      if (oldest === undefined || item.startedAt < oldest.startedAt) {
        oldest = item;
      }
    }
    if (oldest === undefined) {
      spinner.message(fit(`${message} ${failedCount()} failed`));
      return;
    }
    const seconds = Math.floor((performance.now() - oldest.startedAt) / 1_000);
    const parts = [oldest.position, oldest.label];
    if (seconds > 0) {
      parts.push(`${seconds}s`);
    }
    const failed = failedCount();
    if (failed > 0) {
      parts.push(`${failed} failed`);
    }
    spinner.message(fit(`${message} ${parts.join(' · ')}`));
  };

  return {
    report: (write) => {
      spinner.clear();
      try {
        write();
      } finally {
        spinner.start(fit(message));
        render();
      }
    },
    start: render,
    finish: render,
    tick: render,
    stop: (final) => spinner.stop(final),
  };
}

/** Prints a line per event under the clack gutter. */
function linesSink(message: string, inFlight: ReadonlyMap<string, InFlight>, more: boolean): Sink {
  const print = (status: string, item: InFlight, rest: string) => {
    process.stdout.write(`│  ${status.padEnd(5)} ${item.position} ${item.label}${rest}\n`);
  };
  clack.log.step(message);
  return {
    report: (write) => write(),
    start: (item) => {
      if (more) {
        print('start', item, '');
      }
    },
    finish: ({ item, status, detail }) => {
      if (status === 'skip' && !more) {
        return;
      }
      const elapsed = formatDuration(performance.now() - item.startedAt);
      print(status, item, ` (${elapsed})${detail === '' ? '' : ` · ${detail}`}`);
    },
    tick: () => {
      const now = performance.now();
      for (const item of inFlight.values()) {
        const elapsed = now - item.startedAt;
        if (elapsed >= (item.runningLines + 1) * RUNNING_LINE_MS) {
          item.runningLines += 1;
          print('…', item, ` (running ${formatDuration(elapsed)})`);
        }
      }
    },
    stop: (final) => clack.log.step(final),
  };
}

/** The window, params and timings of one frame state. */
export function describeFrameDetail(detail: FrameStateDetail): string {
  const parts: string[] = [];
  if (detail.window === null) {
    parts.push('not rendered');
  } else {
    const widened = detail.widened ? ' (widened: no param value in the capped window)' : '';
    parts.push(
      `window ${formatDuration(detail.window.end - detail.window.start)} to ${new Date(detail.window.end).toISOString()}${widened}`,
    );
  }
  const params = Object.entries(detail.params);
  if (params.length > 0) {
    parts.push(`params ${params.map(([key, value]) => `${key}=${String(value)}`).join(', ')}`);
  }
  const timings = [`sample ${formatDuration(detail.sampleMs)}`];
  if (detail.viewCheckMs !== null) {
    timings.push(`view check ${formatDuration(detail.viewCheckMs)}`);
  }
  if (detail.renderMs !== null) {
    timings.push(`render ${formatDuration(detail.renderMs)}`);
  }
  parts.push(timings.join(', '));
  if (detail.drawers !== null) {
    parts.push(`${detail.drawers} drawer${detail.drawers === 1 ? '' : 's'} opened`);
  }
  return parts.join(' · ');
}

/** The window, interval and pipeline passes of one workflow preview. */
export function describeWorkflowDetail(detail: WorkflowRunDetail): string {
  if (detail.window === null) {
    return 'not run';
  }
  const { from, to, interval_ms: intervalMs } = detail.window;
  return [
    `window ${formatDuration(Date.parse(to) - Date.parse(from))} to ${to}`,
    `interval ${formatDuration(intervalMs)}`,
    `${detail.passes} pass${detail.passes === 1 ? '' : 'es'}`,
  ].join(' · ');
}

/**
 * A duration for a progress line: `340ms` and `2.1s` below ten seconds, then a
 * whole number of days, hours or minutes when it divides evenly (windows), else
 * whole seconds (timings).
 */
export function formatDuration(ms: number): string {
  if (ms < 1_000) {
    return `${Math.round(ms)}ms`;
  }
  if (ms < 10_000) {
    return `${(ms / 1_000).toFixed(1)}s`;
  }
  for (const [unitMs, unit] of [
    [86_400_000, 'd'],
    [3_600_000, 'h'],
    [60_000, 'm'],
  ] as const) {
    if (ms % unitMs === 0) {
      return `${ms / unitMs}${unit}`;
    }
  }
  return `${Math.round(ms / 1_000)}s`;
}
