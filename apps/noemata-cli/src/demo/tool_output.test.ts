import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { runTool, startToolLog } from './tool_output.ts';

it('logs the command and names the last lines of the log in a failure', async () => {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'demo-tool-output-'));
  const file = path.join(dir, 'demo', 'start.log');
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await fsp.writeFile(file, 'from an earlier start\n');
  const logFile = await startToolLog(file);
  const script = 'for i in $(seq 0 24); do echo "line $i"; done; exit 1';

  const failure = runTool({
    binary: '/bin/sh',
    args: ['-c', script],
    step: 'kubectl apply -f failed',
    logFile,
  });

  await expect(failure).rejects.toThrow(
    [
      `kubectl apply -f failed. The last lines of ${file}:`,
      ...Array.from({ length: 20 }, (_, i) => `line ${i + 5}`),
    ].join('\n'),
  );
  expect((await fsp.readFile(file, 'utf8')).split('\n').slice(0, 3)).toEqual([
    '',
    `$ sh -c ${script}`,
    'line 0',
  ]);
});

it('points at the terminal output without a log', async () => {
  await expect(
    runTool({
      binary: '/bin/sh',
      args: ['-c', 'exit 1'],
      step: 'k3d could not stop',
      logFile: null,
    }),
  ).rejects.toThrow('k3d could not stop; see the output above.');
});
