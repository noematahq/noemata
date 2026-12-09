import { getEventListeners } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import { createTerminalCommandIO } from './terminal_command_io.ts';

let lifetime: AbortController;
let input: PassThrough;
let output: PassThrough;
let rendered: string;
let io: ReturnType<typeof createTerminalCommandIO>;

beforeEach(() => {
  lifetime = new AbortController();
  input = new PassThrough();
  output = new PassThrough();
  rendered = '';
  output.on('data', (chunk: Buffer) => {
    rendered += chunk.toString();
  });
  io = createTerminalCommandIO(SILENT_COMMAND_OUTPUT, { input, output }, lifetime.signal);
});
afterEach(() => {
  lifetime.abort();
  input.destroy();
  output.destroy();
});

it('releases real Clack prompts before the command lifetime ends', async () => {
  const prompts = [
    () => io.text({ message: 'Name', nonInteractive: { answer: '' } }),
    () => io.secret({ message: 'Secret', nonInteractive: { answer: '' } }),
    () => io.confirm({ message: 'Proceed', nonInteractive: { answer: true } }),
    () =>
      io.select({
        message: 'Pack',
        options: [{ value: 'one', label: 'One' }],
        nonInteractive: { answer: 'one' },
      }),
    () =>
      io.multiselect({
        message: 'Packs',
        options: [{ value: 'one', label: 'One' }],
        nonInteractive: { answer: [] },
      }),
  ];
  for (const prompt of prompts) {
    const pending = prompt();
    input.write('\r');
    await pending;
    expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(0);
  }
  rendered = '';
  lifetime.abort();
  expect(rendered).toBe('');
});

it('cancels an active Clack prompt and removes the parent listener', async () => {
  const pending = io.text({ message: 'Name', nonInteractive: { answer: '' } });
  lifetime.abort();
  await expect(pending).rejects.toBe(lifetime.signal.reason);
  expect(getEventListeners(lifetime.signal, 'abort')).toHaveLength(0);
});
