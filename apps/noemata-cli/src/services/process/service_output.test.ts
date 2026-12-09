import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { writeServiceOutput } from './service_output.ts';

it('keeps interleaved service output in the log without writing to either terminal stream', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'service-output-'));
  try {
    const file = join(directory, 'noemata.log');
    const stdout = { write: vi.fn() };
    const stderr = { write: vi.fn() };
    writeServiceOutput(file, stdout, 'ready\n');
    writeServiceOutput(file, stderr, 'diagnostic\n');
    writeServiceOutput(file, stdout, 'next\n');
    expect({
      log: await readFile(file, 'utf8'),
      stdout: stdout.write.mock.calls,
      stderr: stderr.write.mock.calls,
    }).toEqual({ log: 'ready\ndiagnostic\nnext\n', stdout: [], stderr: [] });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

it('forwards verbose diagnostics to the selected terminal stream', () => {
  const stream = { write: vi.fn() };
  writeServiceOutput(null, stream, 'details\n');
  expect(stream.write.mock.calls).toEqual([['details\n']]);
});
