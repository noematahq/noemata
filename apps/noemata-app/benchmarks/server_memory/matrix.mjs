import { spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
const completed = process.argv.includes('--resume')
  ? new Set(
      (await readFile('test-output/server-memory/completed.jsonl', 'utf8'))
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line).label),
    )
  : new Set();
const cases = ['idle', 'catalog', 'workflow', 'workflow-inline', 'workflow-sql-inline', 'pages'];
for (let sample = 0; sample < 3; sample++) {
  const order = [...cases.slice(sample), ...cases.slice(0, sample)];
  for (const mode of order) {
    if (completed.has(`${mode}-${sample}`)) {
      continue;
    }
    const child = spawn(
      process.execPath,
      [new URL('./run.mjs', import.meta.url).pathname, mode, `${mode}-${sample}`],
      { stdio: 'inherit' },
    );
    const stop = () => child.kill('SIGTERM');
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    const code = await new Promise((resolve) => child.once('exit', resolve));
    process.removeListener('SIGINT', stop);
    process.removeListener('SIGTERM', stop);
    if (code !== 0) {
      process.exitCode = 1;
      throw new Error(`Server control failed: ${mode}-${sample}`);
    }
  }
}
