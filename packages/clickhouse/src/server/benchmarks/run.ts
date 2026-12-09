import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdirSync, appendFileSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { createHash } from 'node:crypto';
import { cpus, platform, arch } from 'node:os';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';
import { CASES } from './cases.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    directory: { type: 'string', default: 'test-output/compiler-benchmarks' },
    cases: { type: 'string', default: Object.keys(CASES).join(',') },
    samples: { type: 'string', default: '5' },
    mode: { type: 'string', default: 'time' },
    output: { type: 'string', default: 'test-output/compiler-benchmarks.jsonl' },
  },
});
const [action] = positionals;
assert(
  action === 'record' || action === 'measure',
  'Use record or measure; see dev-docs/compiler-workload-benchmarks.md',
);
const directory = resolve(values.directory);
const names = values.cases.split(',');
assert(names.length > 0 && names.every((name) => CASES[name]), 'Unknown benchmark case');
const samples = action === 'record' ? 1 : Number(values.samples);
assert(Number.isInteger(samples) && samples > 0, '--samples must be a positive integer');
assert(values.mode === 'time' || values.mode === 'allocations');
mkdirSync(directory, { recursive: true });
if (action === 'record') {
  const { packFiles } = await import('@noemata/frames/shared/testing/pack_files.ts');
  const files = {
    ...packFiles(),
    '@frames/benchmark/index.frame.json': JSON.stringify({
      view: { imports: { '@opentelemetry/views/traces': { tables: ['traces'] } }, tables: {} },
    }),
  };
  const packs = JSON.stringify(files);
  // A fixture directory is immutable: partial re-records cannot mix different packs.
  const { existsSync } = await import('node:fs');
  if (existsSync(join(directory, 'packs.json'))) {
    assert.equal(
      readFileSync(join(directory, 'packs.json'), 'utf8'),
      packs,
      'Use a new fixture directory for changed packs',
    );
  } else {
    writeFileSync(join(directory, 'packs.json'), packs);
  }
}
const fixtureHash = createHash('sha256')
  .update(readFileSync(join(directory, 'packs.json')))
  .digest('hex');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
const worker = fileURLToPath(new URL('./worker.ts', import.meta.url));
const controller = new AbortController();
const abort = () => controller.abort();
process.once('SIGINT', abort);
process.once('SIGTERM', abort);
try {
  // Each sample is a fresh process, including module loading under the checks lock.
  for (let sample = 0; sample < samples; sample++) {
    for (const name of names) {
      const output = await withChecksLock(
        `compiler benchmark ${action} ${name}`,
        (lease) =>
          new Promise<string>((done, reject) => {
            const child = lease.spawn(
              process.execPath,
              ['--expose-gc', worker, action, directory, name, values.mode],
              {
                env: { ...process.env, NOEMATA_CH_ENGINE: 'chdb', TZ: 'UTC' },
                stdio: 'pipe',
                signal: controller.signal,
              },
            );
            child.stderr.pipe(process.stderr, { end: false });
            let stdout = '';
            child.stdout.on('data', (chunk: Buffer) => {
              stdout += chunk.toString();
            });
            child.once('error', reject);
            child.once('close', (code) => {
              if (code === 0) {
                done(stdout);
              } else {
                reject(new Error(`Benchmark ${name} exited ${code}`));
              }
            });
          }),
      );
      const result: unknown = JSON.parse(output.trim());
      assert(result && typeof result === 'object');
      const recordingHash = createHash('sha256')
        .update(readFileSync(join(directory, `${name}.bin`)))
        .digest('hex');
      const line = JSON.stringify({
        revision,
        machine: {
          platform: platform(),
          arch: arch(),
          cpu: cpus()[0]?.model,
          cores: cpus().length,
        },
        dirty,
        recordingHash,
        node: process.version,
        fixtureHash,
        sample,
        ...result,
      });
      if (action === 'measure') {
        appendFileSync(values.output, `${line}\n`);
      }
      process.stdout.write(`${line}\n`);
    }
  }
} finally {
  controller.abort();
  process.off('SIGINT', abort);
  process.off('SIGTERM', abort);
}
