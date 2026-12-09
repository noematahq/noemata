import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { FrameTestOutcome } from '@noemata/frames/shared/runner/test_frames.ts';
import {
  describeFrameDetail,
  describeWorkflowDetail,
  formatDuration,
  startCheckProgress,
} from './progress.ts';

const spinnerCalls = vi.hoisted(() => ({
  start: vi.fn(),
  message: vi.fn(),
  stop: vi.fn(),
  clear: vi.fn(),
}));
vi.mock('@clack/prompts', () => ({
  log: { step: (message: string) => process.stdout.write(`◇  ${message}\n`) },
  spinner: () => spinnerCalls,
}));

let written: string[];

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  written = [];
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    written.push(String(chunk));
    return true;
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const clean: FrameTestOutcome = {
  target: 'a',
  label: 'default',
  settled: true,
  errors: [],
  pendingNodes: [],
};

const detail = {
  window: null,
  widened: false,
  params: {},
  sampleMs: 0,
  viewCheckMs: null,
  renderMs: null,
  drawers: null,
};

test('lines mode prints finished items and a running line every 5s, per item', () => {
  const progress = startCheckProgress('Rendering frames…', { mode: 'lines', more: false });
  progress.onEvent({ started: { target: 'a', label: 'default', index: 1, total: 2 } });
  progress.onEvent({ started: { target: 'b', label: 'case 1', index: 2, total: 2 } });
  vi.advanceTimersByTime(2_000);
  progress.onEvent({
    finished: { target: 'a', label: 'default', index: 1, total: 2, outcome: clean, detail },
  });
  vi.advanceTimersByTime(9_000);
  progress.onEvent({
    finished: {
      target: 'b',
      label: 'case 1',
      index: 2,
      total: 2,
      outcome: { ...clean, target: 'b', label: 'case 1', settled: false },
      detail,
    },
  });
  progress.stop('Frames rendered.');

  expect(written.join('')).toBe(
    [
      '◇  Rendering frames…',
      '│  ok    1/2 frame a (2.0s)',
      '│  …     2/2 frame b (case 1) (running 5.0s)',
      '│  …     2/2 frame b (case 1) (running 10s)',
      '│  FAIL  2/2 frame b (case 1) (11s)',
      '◇  Frames rendered.',
      '',
    ].join('\n'),
  );
});

test('more-progress adds start lines and detail', () => {
  const progress = startCheckProgress('Previewing workflows…', { mode: 'lines', more: true });
  progress.onWorkflowEvent({ started: { ref: 'w.workflows.json#x', index: 1, total: 1 } });
  progress.onWorkflowEvent({
    finished: {
      ref: 'w.workflows.json#x',
      index: 1,
      total: 1,
      outcome: { ref: 'w.workflows.json#x', path: 'w.workflows.json', ok: true, emitted: 0 },
      detail: { window: null, passes: 0 },
    },
  });
  expect(written.slice(0, 3)).toEqual([
    '◇  Previewing workflows…\n',
    '│  start 1/1 workflow w.workflows.json#x\n',
    '│  ok    1/1 workflow w.workflows.json#x (0ms) · not run\n',
  ]);
});

test('describes the window, params and timings of an item', () => {
  expect({
    frame: describeFrameDetail({
      window: {
        start: Date.parse('2026-09-15T12:00:00Z'),
        end: Date.parse('2026-09-16T12:00:00Z'),
      },
      widened: true,
      params: { ServiceName: 'checkout' },
      sampleMs: 320,
      viewCheckMs: null,
      renderMs: 2_140,
      drawers: 2,
    }),
    workflow: describeWorkflowDetail({
      window: {
        from: '2026-09-15T23:45:00.000Z',
        to: '2026-09-16T00:00:00.000Z',
        interval_ms: 86_400_000,
      },
      passes: 1,
    }),
  }).toEqual({
    frame:
      'window 1d to 2026-09-16T12:00:00.000Z (widened: no param value in the capped window) · params ServiceName=checkout · sample 320ms, render 2.1s · 2 drawers opened',
    workflow: 'window 15m to 2026-09-16T00:00:00.000Z · interval 1d · 1 pass',
  });
});

test('formats durations', () => {
  expect([340, 2_140, 12_400, 900_000, 86_400_000].map(formatDuration)).toEqual([
    '340ms',
    '2.1s',
    '12s',
    '15m',
    '1d',
  ]);
});

test('clears the live status before diagnostics and restores the current status', () => {
  const progress = startCheckProgress('Rendering frames…', { mode: 'spinner', more: false });
  progress.onEvent({ started: { target: 'waiting', label: 'default', index: 1, total: 1 } });
  progress.report(() => {
    expect(spinnerCalls.clear).toHaveBeenCalledOnce();
    expect(spinnerCalls.start).toHaveBeenCalledTimes(1);
  });
  expect(spinnerCalls.start).toHaveBeenCalledTimes(2);
  expect(spinnerCalls.message).toHaveBeenLastCalledWith(expect.stringContaining('frame waiting'));
  progress.stop('Done');
});

test('omits individual skipped items unless more-progress is requested', () => {
  const progress = startCheckProgress('Rendering', { mode: 'lines', more: false });
  progress.onEvent({ started: { target: 'a', label: 'default', index: 1, total: 1 } });
  progress.onEvent({
    finished: {
      target: 'a',
      label: 'default',
      index: 1,
      total: 1,
      outcome: { ...clean, skipped: 'no sample' },
      detail,
    },
  });
  progress.stop('Done');
  expect(written.join('')).not.toContain('frame a');
});
