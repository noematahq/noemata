import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { DETECTORS } from './config.ts';

const {
  positionals: [action],
  values,
} = parseArgs({
  allowPositionals: true,
  options: {
    directory: { type: 'string', default: 'test-output/detector-matrix' },
    'linux-container': { type: 'string' },
    samples: { type: 'string', default: '3' },
    case: { type: 'string' },
    profile: { type: 'boolean', default: false },
    diagnostics: { type: 'boolean', default: false },
  },
});
assert(action === 'record' || action === 'measure');
const cases: { name: string; detector: string; owners: number; views: string; source?: string }[] =
  [
    ...DETECTORS.map((detector) => ({ name: detector, detector, owners: 10, views: 'shared' })),
    ...[1, 100].map((owners) => ({
      name: `threshold-${owners}`,
      detector: 'service_error_rate',
      owners,
      views: 'shared',
    })),
    ...[10, 100].map((owners) => ({
      name: `views-${owners}`,
      detector: 'service_error_rate',
      owners,
      views: 'separate',
    })),
    ...[10, 100].map((owners) => ({
      name: `global-${owners}`,
      detector: 'service_error_rate',
      owners,
      views: 'shared',
      source: 'threshold-1',
    })),
  ];
const selected =
  values.case === undefined ? cases : cases.filter(({ name }) => name === values.case);
assert(selected.length > 0, `Unknown case ${values.case}`);
const samples = action === 'record' ? 1 : Number(values.samples);
assert(Number.isInteger(samples) && samples > 0);
assert(!(values.profile || values.diagnostics) || (selected.length === 1 && samples === 1));
const controller = new AbortController();
const abort = () => controller.abort();
process.once('SIGINT', abort);
process.once('SIGTERM', abort);
try {
  for (let sample = 0; sample < samples; sample++) {
    for (let index = 0; index < selected.length; index++) {
      const entry = selected[(index + sample) % selected.length]!;
      const directory = join(values.directory, entry.name);
      if (
        action === 'record' &&
        (await access(join(directory, 'complete.json')).then(
          () => true,
          () => false,
        ))
      ) {
        continue;
      }
      process.stderr.write(`${action} ${entry.name}, sample ${sample + 1}/${samples}\n`);
      const suffix = values.profile
        ? 'profile'
        : values.diagnostics
          ? 'diagnostics'
          : values['linux-container']
            ? 'linux'
            : process.platform;
      await new Promise<void>((done, reject) => {
        const child = spawn(
          process.execPath,
          [
            new URL('./run.ts', import.meta.url).pathname,
            action === 'record' && entry.source !== undefined ? 'rebind' : action,
            `--directory=${directory}`,
            `--sample-offset=${sample}`,
            `--ticks=${6000 / entry.owners}`,
            `--detectors=${entry.detector}`,
            `--owners=${entry.owners}`,
            `--views=${entry.views}`,
            '--concurrency=1',
            ...(entry.source !== undefined
              ? ['--timeline=global', `--source=${join(values.directory, entry.source)}`]
              : []),
            `--output=${join(values.directory, `${entry.name}-${suffix}.jsonl`)}`,
            ...(values['linux-container']
              ? [`--linux-container=${values['linux-container']}`]
              : []),
            ...(values.profile ? ['--profile'] : []),
            ...(values.diagnostics ? ['--diagnostics'] : []),
          ],
          { stdio: 'inherit', signal: controller.signal },
        );
        child.once('error', reject);
        child.once('exit', (code) =>
          code === 0 ? done() : reject(new Error(`Matrix ${entry.name} exited ${code}`)),
        );
      });
    }
  }
} finally {
  controller.abort();
  process.off('SIGINT', abort);
  process.off('SIGTERM', abort);
}
