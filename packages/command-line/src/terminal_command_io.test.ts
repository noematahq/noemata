import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { confirm, multiselect, password, select, text } from '@clack/prompts';
import { CommandCancelledError } from '@noemata/commands/command_input_errors.ts';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createTerminalCommandIO } from './terminal_command_io.ts';

vi.mock('@clack/prompts', () => ({
  confirm: vi.fn(),
  multiselect: vi.fn(),
  password: vi.fn(),
  select: vi.fn(),
  text: vi.fn(),
  isCancel: (value: unknown) => typeof value === 'symbol',
}));
let lifetime: AbortController;
let input: PassThrough;
let output: PassThrough;
let io: ReturnType<typeof createTerminalCommandIO>;
const log = vi.fn();
beforeEach(() => {
  vi.clearAllMocks();
  lifetime = new AbortController();
  input = new PassThrough();
  output = new PassThrough();
  io = createTerminalCommandIO(
    { ...SILENT_COMMAND_OUTPUT, log },
    { input, output },
    lifetime.signal,
  );
});
afterEach(() => {
  lifetime.abort();
  input.destroy();
  output.destroy();
});

it('routes all prompt types through the supplied terminal and command lifetime', async () => {
  vi.mocked(text).mockResolvedValue('name');
  vi.mocked(password).mockResolvedValue('secret');
  vi.mocked(select).mockResolvedValue('one');
  vi.mocked(multiselect).mockResolvedValue(['one']);
  vi.mocked(confirm).mockResolvedValue(false);
  const options = [{ value: 'one', label: 'One' }];
  expect([
    await io.text({ message: 'Name', initialValue: 'start', nonInteractive: { answer: 'unused' } }),
    await io.secret({ message: 'Secret', nonInteractive: { abort: 'Supply a secret' } }),
    await io.select({
      message: 'Pack',
      options,
      initialValue: 'one',
      nonInteractive: { answer: 'one' },
    }),
    await io.multiselect({
      message: 'Packs',
      options,
      initialValues: ['one'],
      nonInteractive: { answer: [] },
    }),
    await io.confirm({ message: 'Proceed', initialValue: true, nonInteractive: { answer: true } }),
  ]).toEqual(['name', 'secret', 'one', ['one'], false]);
  for (const prompt of [text, password, select, multiselect, confirm]) {
    expect(prompt).toHaveBeenCalledWith(
      expect.objectContaining({ input, output, signal: expect.any(AbortSignal) }),
    );
  }
  expect(password).toHaveBeenCalledWith(
    expect.not.objectContaining({ nonInteractive: expect.anything() }),
  );
  expect(multiselect).toHaveBeenCalledWith(expect.objectContaining({ required: false }));
  expect(log).not.toHaveBeenCalled();
});

it('uses shared string validation for interactive editing', async () => {
  vi.mocked(text).mockImplementation(async (options) => {
    if (typeof options.validate !== 'function') {
      throw new Error('Expected a validator');
    }
    expect(await options.validate('')).toBe('A value is required.');
    expect(await options.validate('bad')).toBe('Use a longer name.');
    expect(await options.validate('valid')).toBeUndefined();
    return 'valid';
  });
  await expect(
    io.text({
      message: 'Name',
      required: true,
      validate: (value) => (value.length < 4 ? 'Use a longer name.' : null),
      nonInteractive: { abort: 'Supply a name' },
    }),
  ).resolves.toBe('valid');
});

it('reports user cancellation distinctly from unattended aborts', async () => {
  vi.mocked(confirm).mockResolvedValue(Symbol('cancel'));
  await expect(
    io.confirm({ message: 'Proceed', nonInteractive: { answer: true } }),
  ).rejects.toThrow(CommandCancelledError);
});

it('passes cancellation to an active prompt and propagates its reason', async () => {
  vi.mocked(password).mockImplementation(
    ({ signal }) =>
      new Promise((resolve) => {
        signal?.addEventListener('abort', () => resolve(Symbol('cancel')), { once: true });
      }),
  );
  const pending = io.secret({ message: 'Secret', nonInteractive: { abort: 'Supply a secret' } });
  lifetime.abort();
  await expect(pending).rejects.toBe(lifetime.signal.reason);
});

it('rejects overlapping prompts and releases the terminal after completion', async () => {
  const pending = Promise.withResolvers<boolean | symbol>();
  vi.mocked(confirm).mockReturnValueOnce(pending.promise).mockResolvedValue(true);
  const first = io.confirm({ message: 'First', nonInteractive: { answer: true } });
  await expect(io.confirm({ message: 'Second', nonInteractive: { answer: true } })).rejects.toThrow(
    'Another prompt is already active.',
  );
  pending.resolve(true);
  await first;
  await expect(io.confirm({ message: 'Third', nonInteractive: { answer: true } })).resolves.toBe(
    true,
  );
});

it('does not start a prompt after cancellation', async () => {
  lifetime.abort();
  await expect(io.text({ message: 'Name', nonInteractive: { answer: 'unused' } })).rejects.toBe(
    lifetime.signal.reason,
  );
  expect(text).not.toHaveBeenCalled();
});

it('handles empty option lists without opening an unusable prompt', async () => {
  await expect(
    io.multiselect({ message: 'Packs', options: [], nonInteractive: { answer: [] } }),
  ).resolves.toEqual([]);
  await expect(
    io.multiselect({
      message: 'Packs',
      options: [],
      required: true,
      nonInteractive: { answer: [] },
    }),
  ).rejects.toThrow('Select at least one option.');
  await expect(
    io.select({ message: 'Pack', options: [], nonInteractive: { abort: 'No options' } }),
  ).rejects.toThrow('A selection prompt requires at least one option.');
  expect(multiselect).not.toHaveBeenCalled();
  expect(select).not.toHaveBeenCalled();
});

it('asks for numbers, dates, and durations as validated text', async () => {
  const validators: Array<(value: string | undefined) => string | Error | undefined> = [];
  vi.mocked(text).mockImplementation(async (options) => {
    if (typeof options.validate !== 'function') {
      throw new Error('Expected a validator');
    }
    validators.push(options.validate);
    return ' 12.5 ';
  });
  expect(
    await io.number({ message: 'Hours', initialValue: 24, nonInteractive: { answer: 1 } }),
  ).toBe(12.5);
  expect(text).toHaveBeenCalledWith(expect.objectContaining({ initialValue: '24' }));
  vi.mocked(text).mockResolvedValue('2026-10-21');
  expect(
    await io.date({ message: 'From', placeholder: 'YYYY-MM-DD', nonInteractive: { answer: '' } }),
  ).toBe('2026-10-21');
  expect(text).toHaveBeenCalledWith(expect.objectContaining({ placeholder: 'YYYY-MM-DD' }));
  vi.mocked(text).mockResolvedValue('1h');
  expect(await io.duration({ message: 'Every', nonInteractive: { answer: '' } })).toBe('1h');
  expect([validators[0]!('x'), validators[0]!('3'), validators[0]!(undefined)]).toEqual([
    'Enter a number.',
    undefined,
    'Enter a number.',
  ]);
});

it('rejects a submitted number outside the prompt bounds', async () => {
  vi.mocked(text).mockResolvedValue('3');
  await expect(
    io.number({ message: 'Runs', minimum: 4, nonInteractive: { answer: 4 } }),
  ).rejects.toThrow('Enter a number of at least 4.');
});
