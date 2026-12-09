import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { expect, test } from 'vitest';

const execute = promisify(execFile);
const script = fileURLToPath(new URL('./native_profile.sh', import.meta.url));

test('native profiling preserves worker output and propagates worker failures', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'native-profile-'));
  try {
    await writeFile(
      join(directory, 'heaptrack'),
      '#!/bin/sh\nshift 2\necho "profiler header"\n"$@"\nstatus=$?\necho "profiler footer"\nexit "$status"\n',
      { mode: 0o755 },
    );
    const env = {
      ...process.env,
      PATH: `${directory}:${process.env.PATH}`,
      SOAK_NATIVE_PATH: join(directory, 'success'),
    };
    const result = await execute(
      'sh',
      [
        script,
        'heaptrack',
        process.execPath,
        '-e',
        'console.log(JSON.stringify({verification:"verified"}))',
      ],
      { env, timeout: 5000 },
    );
    expect({
      output: result.stdout,
      file: await readFile(join(env.SOAK_NATIVE_PATH, 'result.json'), 'utf8'),
    }).toEqual({ output: '{"verification":"verified"}\n', file: '{"verification":"verified"}\n' });
    await expect(
      execute('sh', [script, 'heaptrack', process.execPath, '-e', 'process.exit(7)'], {
        env: { ...env, SOAK_NATIVE_PATH: join(directory, 'failure') },
        timeout: 5000,
      }),
    ).rejects.toMatchObject({ code: 7 });
    await expect(
      execute('sh', [script, 'heaptrack', process.execPath, '-e', 'process.exit(0)'], {
        env,
        timeout: 5000,
      }),
    ).rejects.toMatchObject({ code: 1 });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
