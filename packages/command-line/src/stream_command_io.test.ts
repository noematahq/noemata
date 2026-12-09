import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { createStreamCommandIO } from './stream_command_io.ts';
let lifetime: AbortController;
let streams: {
  stdin: PassThrough & { isTTY: boolean };
  stdout: PassThrough;
  stderr: PassThrough & { isTTY: boolean };
};
beforeEach(() => {
  lifetime = new AbortController();
  streams = {
    stdin: Object.assign(new PassThrough(), { isTTY: false }),
    stdout: new PassThrough(),
    stderr: Object.assign(new PassThrough(), { isTTY: false }),
  };
});
afterEach(() => {
  lifetime.abort();
  Object.values(streams).forEach((stream) => stream.destroy());
});

it.each([
  [false, false, 'non-interactive'],
  [true, false, 'non-interactive'],
  [false, true, 'non-interactive'],
  [true, true, 'interactive'],
] as const)('selects prompt mode with stdin TTY %s and stderr TTY %s', (stdin, stderr, mode) => {
  streams.stdin.isTTY = stdin;
  streams.stderr.isTTY = stderr;
  expect(createStreamCommandIO(streams, lifetime.signal).mode).toBe(mode);
});

it('routes logs independently of terminal prompt capability', () => {
  const io = createStreamCommandIO(streams, lifetime.signal);
  io.log('info', 'result');
  io.log('warn', 'warning');
  expect({
    stdout: streams.stdout.read()?.toString(),
    stderr: streams.stderr.read()?.toString(),
  }).toEqual({ stdout: 'result\n', stderr: 'warning\n' });
});

it('writes an intro, a note with its title before the message, and an outro to stdout', () => {
  const io = createStreamCommandIO(streams, lifetime.signal);
  io.intro('Publish: demo');
  io.note('a.json\nb.json', 'Changes');
  io.outro('Published.');
  expect(streams.stdout.read()?.toString()).toBe(
    'Publish: demo\nChanges\na.json\nb.json\nPublished.\n',
  );
});

it('writes a line for each progress update with its count', () => {
  const io = createStreamCommandIO(streams, lifetime.signal);
  const counted = io.progress('Reading', { total: 3 });
  counted.update(1);
  counted.update(3, { message: 'Reading parts' });
  counted.stop('Read');
  const open = io.progress('Scanning');
  open.update(7);
  expect(streams.stdout.read()?.toString()).toBe(
    'Reading\nReading (1/3)\nReading parts (3/3)\nRead\nScanning\nScanning (7)\n',
  );
});
