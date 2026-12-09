import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CommandIO } from './command_io.ts';
import { CommandInputError } from './command_input_errors.ts';
import { phasedRun, runPhasedCommand, type PhasedCommand } from './command_phases.ts';
import { createNonInteractiveCommandIO } from './non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from './silent_command_output.ts';

/** Reads return the current value; writes record applied values. */
interface Reads {
  current(): string;
}
interface Writes {
  apply(value: string): void;
}

type Command = PhasedCommand<{ value: string }, Reads, Writes, string>;

let lifetime: AbortController;
let io: CommandIO;
let applied: string[];
let events: string[];
beforeEach(() => {
  lifetime = new AbortController();
  io = createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, lifetime.signal);
  applied = [];
  events = [];
});
afterEach(() => lifetime.abort());

function run(command: Command, value: string): Promise<string> {
  return runPhasedCommand(command, {
    args: { value },
    io,
    signal: lifetime.signal,
    operations: {
      reads: { current: () => 'old' },
      writes: {
        apply: (change) => {
          events.push('write');
          applied.push(change);
        },
      },
    },
    onCommit: () => events.push('commit'),
  });
}

/** Confirms a replacement and returns a result without committing when the value is unchanged or declined. */
const replace: Command = async ({ args, io, reads }) => {
  if (args.value === reads.current()) {
    return { result: 'unchanged' };
  }
  const confirmed = await io.confirm({
    message: `Replace ${reads.current()}?`,
    nonInteractive: { answer: true },
  });
  if (!confirmed) {
    return { result: 'declined' };
  }
  return {
    commit: async ({ writes }) => {
      writes.apply(args.value);
      return 'replaced';
    },
  };
};

describe('runPhasedCommand', () => {
  it('runs the commit after questions and returns its result', async () => {
    expect(await run(replace, 'new')).toBe('replaced');
    expect(applied).toEqual(['new']);
    expect(events).toEqual(['commit', 'write']);
  });

  it('returns the question-phase result when there is nothing to apply', async () => {
    expect(await run(replace, 'old')).toBe('unchanged');
    expect(events).toEqual([]);
  });

  it('refuses a prompt in the commit', async () => {
    const asksLate: Command = async ({ io }) => ({
      commit: async () => {
        await io.confirm({ message: 'Sure?', nonInteractive: { answer: true } });
        return 'asked';
      },
    });

    await expect(run(asksLate, 'new')).rejects.toThrow(
      new CommandInputError('A command cannot ask a question after it starts committing.'),
    );
  });

  it('runs as a registry function with the given operations', async () => {
    const run = phasedRun(replace, {
      reads: { current: () => 'old' },
      writes: { apply: (change: string) => applied.push(change) },
    });

    expect(
      await run({
        args: { value: 'new' },
        io,
        signal: lifetime.signal,
        host: null,
        emit: () => {},
      }),
    ).toBe('replaced');
    expect(applied).toEqual(['new']);
  });
});
