import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CommandAbortedError } from './command_errors.ts';
import { createNonInteractiveCommandIO } from './non_interactive_command_io.ts';
import { SILENT_COMMAND_OUTPUT } from './silent_command_output.ts';

let lifetime: AbortController;
let io: ReturnType<typeof createNonInteractiveCommandIO>;
beforeEach(() => {
  lifetime = new AbortController();
  io = createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, lifetime.signal);
});
afterEach(() => lifetime.abort());

describe('createNonInteractiveCommandIO', () => {
  it('answers a prompt with its non-interactive answer', async () => {
    await expect(
      io.select({
        message: 'Resolve conflicts',
        options: [
          { value: 'ours', label: 'Keep ours' },
          { value: 'theirs', label: 'Keep theirs' },
        ],
        nonInteractive: { answer: 'theirs' },
      }),
    ).resolves.toBe('theirs');
    await expect(
      io.confirm({ message: 'Continue?', nonInteractive: { answer: false } }),
    ).resolves.toBe(false);
  });

  it('aborts with the message of an abort answer', async () => {
    const result = io.confirm({
      message: 'Delete remote files?',
      nonInteractive: { abort: 'Pass --accept-ours to delete them.' },
    });
    await expect(result).rejects.toThrow(CommandAbortedError);
    await expect(result).rejects.toThrow('Pass --accept-ours to delete them.');
  });
});

it('preserves string answers and does not substitute interactive initial values', async () => {
  expect(
    await io.text({ message: 'Name', initialValue: 'default', nonInteractive: { answer: '' } }),
  ).toBe('');
  expect(await io.secret({ message: 'Password', nonInteractive: { answer: '  private  ' } })).toBe(
    '  private  ',
  );
  expect(
    await io.multiselect({
      message: 'Packs',
      options: [{ value: 'one', label: 'One' }],
      initialValues: ['one'],
      nonInteractive: { answer: [] },
    }),
  ).toEqual([]);
});

it('validates strings and selections before returning unattended answers', async () => {
  await expect(
    io.text({ message: 'Name', required: true, nonInteractive: { answer: '' } }),
  ).rejects.toThrow('A value is required.');
  await expect(
    io.secret({
      message: 'Password',
      validate: (value) => (value.length < 8 ? 'Use at least eight characters.' : null),
      nonInteractive: { answer: 'short' },
    }),
  ).rejects.toThrow('Use at least eight characters.');
  await expect(
    io.select({
      message: 'Pack',
      options: [{ value: 'one', label: 'One' }],
      nonInteractive: { answer: 'missing' },
    }),
  ).rejects.toThrow('Select one of the offered options.');
  const options = [{ value: 'one', label: 'One' }];
  for (const answer of [[], ['one', 'one'], ['missing']]) {
    await expect(
      io.multiselect({ message: 'Packs', options, required: true, nonInteractive: { answer } }),
    ).rejects.toThrow();
  }
});

it('does not write secrets to command output', async () => {
  const messages: string[] = [];
  const output = createNonInteractiveCommandIO(
    {
      ...SILENT_COMMAND_OUTPUT,
      log: (_level, message) => messages.push(message),
    },
    lifetime.signal,
  );
  await output.secret({ message: 'Password', nonInteractive: { answer: 'private-value' } });
  expect(messages).toEqual([]);
});

it('uses the command lifetime for every prompt', async () => {
  lifetime.abort();
  const prompts = [
    () => io.text({ message: 'Name', nonInteractive: { answer: 'name' } }),
    () => io.secret({ message: 'Secret', nonInteractive: { answer: 'secret' } }),
    () =>
      io.select({
        message: 'Pack',
        options: [{ value: 'one', label: 'One' }],
        nonInteractive: { answer: 'one' },
      }),
    () => io.multiselect({ message: 'Packs', options: [], nonInteractive: { answer: [] } }),
    () => io.confirm({ message: 'Proceed', nonInteractive: { answer: true } }),
  ];
  await Promise.all(prompts.map((prompt) => expect(prompt()).rejects.toBe(lifetime.signal.reason)));
});

it('validates number, date, and duration answers', async () => {
  expect(
    await io.number({ message: 'Hours', minimum: 1, maximum: 48, nonInteractive: { answer: 24 } }),
  ).toBe(24);
  expect(await io.date({ message: 'From', nonInteractive: { answer: '2026-10-21' } })).toBe(
    '2026-10-21',
  );
  expect(
    await io.date({ message: 'From', nonInteractive: { answer: '2026-10-21T09:30:00+02:00' } }),
  ).toBe('2026-10-21T09:30:00+02:00');
  expect(await io.duration({ message: 'Every', nonInteractive: { answer: '5m' } })).toBe('5m');
  const failures = await Promise.all(
    [
      io.number({ message: 'Hours', minimum: 1, nonInteractive: { answer: 0 } }),
      io.number({ message: 'Hours', maximum: 48, nonInteractive: { answer: 49 } }),
      io.number({ message: 'Runs', integer: true, nonInteractive: { answer: 1.5 } }),
      io.number({ message: 'Runs', nonInteractive: { answer: Number.NaN } }),
      io.date({ message: 'From', nonInteractive: { answer: '2026-13-01' } }),
      io.date({ message: 'From', nonInteractive: { answer: '2026-10-21T09:30' } }),
      io.duration({ message: 'Every', nonInteractive: { answer: '0s' } }),
      io.duration({ message: 'Every', nonInteractive: { answer: '5 minutes' } }),
    ].map((result) =>
      result.then(
        () => 'resolved',
        (error: Error) => error.message,
      ),
    ),
  );
  expect(failures).toEqual([
    'Enter a number of at least 1.',
    'Enter a number of at most 48.',
    'Enter a whole number.',
    'Enter a number.',
    'Enter a date as YYYY-MM-DD, or a date-time such as 2026-10-21T09:30:00Z.',
    'Enter a date as YYYY-MM-DD, or a date-time such as 2026-10-21T09:30:00Z.',
    'Enter a duration such as 30s, 5m, 1h, or 7d.',
    'Enter a duration such as 30s, 5m, 1h, or 7d.',
  ]);
});
