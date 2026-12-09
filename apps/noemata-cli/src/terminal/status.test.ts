import * as clack from '@clack/prompts';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { statusLine, TerminalStatus } from './status.ts';

const calls = vi.hoisted(() => ({ start: vi.fn(), message: vi.fn(), clear: vi.fn() }));
vi.mock('@clack/prompts', () => ({
  spinner: () => calls,
  isCI: () => false,
  log: { step: vi.fn() },
}));
beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

it('bounds long, multiline and colored status details to a single row', () => {
  expect(statusLine('\x1b[31mabcdefghijk\x1b[0m\nsecond', 18)).toBe('abcdefghij…');
  expect(statusLine('界界界界界界', 18)).toBe('界界界界界…');
});

it('updates one spinner, clears it before review, and can start the next phase', () => {
  vi.stubGlobal('process', { ...process, stdout: { isTTY: true, columns: 80 } });
  const status = new TerminalStatus(true);
  status.update('Preparing');
  status.update('Validating');
  status.update('Validating');
  status.clear();
  status.update('Publishing');
  status.clear();
  expect({
    starts: calls.start.mock.calls,
    updates: calls.message.mock.calls,
    clears: calls.clear.mock.calls,
  }).toEqual({
    starts: [['Preparing'], ['Publishing']],
    updates: [['Validating']],
    clears: [[], []],
  });
});

it('uses plain status lines when stdout is redirected even with interactive stdin', () => {
  vi.stubGlobal('process', { ...process, stdin: { isTTY: true }, stdout: { isTTY: false } });
  const status = new TerminalStatus(true);
  status.update('Preparing');
  status.update('Preparing');
  status.clear();
  expect(calls.start).not.toHaveBeenCalled();
  expect(vi.mocked(clack.log.step).mock.calls).toEqual([['Preparing']]);
});
