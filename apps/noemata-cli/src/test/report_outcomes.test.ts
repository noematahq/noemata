import { beforeEach, expect, it, vi } from 'vitest';
import * as clack from '@clack/prompts';
import type { FrameTestOutcome } from '@noemata/frames/shared/runner/test_frames.ts';
import {
  failureSummary,
  formatFrameTestFailures,
  formatOutcome,
  formatWorkflowOutcome,
  reportOutcomes,
  reportWorkflowOutcomes,
} from './report_outcomes.ts';

vi.mock('@clack/prompts', () => ({ log: { warn: vi.fn(), info: vi.fn(), error: vi.fn() } }));
beforeEach(() => vi.clearAllMocks());
const frame: FrameTestOutcome = {
  target: 'services',
  label: 'default',
  settled: true,
  pendingNodes: [],
  errors: [],
};

it('prints editor locations instead of JSON pointers', () => {
  expect(
    formatOutcome(
      {
        ...frame,
        errors: [
          {
            message: 'Missing value',
            pointer: '/page/value',
            source: { path: '@frames/shared.templates.json', line: 28, column: 13 },
          },
        ],
      },
      { projectDir: '/workspace', cwd: '/workspace' },
    ),
  ).toBe('services (default)\n  • @frames/shared.templates.json:28:13 Missing value');
  expect(
    formatWorkflowOutcome({
      ref: '@frames/w.workflows.json#slow',
      path: '@frames/w.workflows.json',
      ok: false,
      emitted: 0,
      error: 'Failed',
      stepIndex: 0,
      source: { path: '@frames/w.workflows.json', line: 12, column: 5 },
    }),
  ).toBe('@frames/w.workflows.json:12:5 (#slow [step 0])\n  • Failed');
});

it('groups skipped states and retains skip counts when other states fail', () => {
  const outcomes = [
    frame,
    { ...frame, errors: [{ message: 'Failed' }] },
    { ...frame, skipped: 'required param has no value' },
    { ...frame, skipped: 'required param has no value' },
  ];
  expect(reportOutcomes({ ok: false, outcomes, unhandledErrors: [] }, 'Frame states')).toBe(
    'Frame states: 1 passed, 1 failed, 2 skipped.',
  );
  expect(vi.mocked(clack.log.warn).mock.calls).toEqual([
    ['Skipped 2 frame states: required param has no value'],
  ]);
  expect(
    reportWorkflowOutcomes({
      ok: false,
      outcomes: [],
      loadErrors: new Map([['broken', [new Error('bad')]]]),
    }),
  ).toBe('Workflows: 0 passed, 0 failed, 0 skipped, 1 file failed to load.');
});

it('bounds pending details and reports omitted nodes', () => {
  const text = formatWorkflowOutcome({
    ref: 'w#slow',
    path: 'w',
    ok: false,
    emitted: 0,
    error: 'Timed out',
    pendingNodes: Array.from({ length: 20 }, (_, n) => `node ${n} (@expr/query)`),
  });
  expect(text).toContain('Pending:\n    node 0 (@expr/query)');
  expect(text).toMatch(/… \d+ more pending nodes/);
  expect(text).not.toContain('node 19');
});

it('ranks failing targets and limits the recap to five', () => {
  const failed = { ...frame, errors: [{ message: 'Failed' }] };
  expect(
    failureSummary(
      {
        ok: false,
        unhandledErrors: [],
        outcomes: [
          failed,
          failed,
          ...['a', 'b', 'c', 'd', 'e'].map((target) => ({ ...failed, target })),
        ],
      },
      { ok: true, outcomes: [], loadErrors: new Map() },
      { ok: true, outcomes: [], unhandledErrors: [] },
    ),
  ).toEqual([
    'Frame services (2 failed)',
    'Frame a (1 failed)',
    'Frame b (1 failed)',
    'Frame c (1 failed)',
    'Frame d (1 failed)',
    '… 1 more failing targets; see errors above.',
  ]);
});

it('reports suite errors even when every frame state passed', () => {
  const report = { ok: false, outcomes: [frame], unhandledErrors: ['escaped failure'] };
  expect({
    failures: formatFrameTestFailures(report),
    summary: reportOutcomes(report, 'Frame states'),
    printed: vi.mocked(clack.log.error).mock.calls,
  }).toEqual({
    failures: ['Unhandled render error (source frame unknown): escaped failure'],
    summary: 'Frame states: 1 passed, 0 failed, 0 skipped. 1 unhandled error.',
    printed: [['Frame states: Unhandled render error (source frame unknown): escaped failure']],
  });
});
