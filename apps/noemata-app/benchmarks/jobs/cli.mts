import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import {
  closeSync,
  cpSync,
  mkdirSync,
  openSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { prepareHarness } from './prepare_harness.mjs';
import { batchJob, validateJob } from './plan.ts';
import { inventory, sha256 } from './artifacts.mjs';
import type { BenchmarkJob } from './types.ts';

const [command, configPath, outputPath] = process.argv.slice(2);
assert(
  configPath && outputPath,
  'Usage: node cli.mts prepare|submit|status|fetch|cancel job.json output-directory',
);
const config = JSON.parse(readFileSync(configPath, 'utf8')) as BenchmarkJob;
validateJob(config);
const output = resolve(outputPath);
mkdirSync(output, { recursive: true });
const cloud = (...args: string[]) => {
  const log = join(output, 'cloud.log');
  const stderr = openSync(log, 'a');
  try {
    return execFileSync('gcloud', args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', stderr],
      env: {
        ...process.env,
        CLOUDSDK_STORAGE_PROCESS_COUNT: '1',
        CLOUDSDK_STORAGE_THREAD_COUNT: '4',
        CLOUDSDK_STORAGE_SLICED_OBJECT_DOWNLOAD_THRESHOLD: '0',
      },
    });
  } catch (error) {
    process.stderr.write(`Cloud command failed. Details: ${log}\n`);
    throw error;
  } finally {
    closeSync(stderr);
  }
};
const prefix = `gs://${config.bucket}/jobs/${config.job_id}`;
const selection = [config.job_id, `--project=${config.project}`, `--location=${config.region}`];
if (command === 'prepare') {
  const input = join(output, 'input');
  mkdirSync(input); // Refuse to overwrite an existing bundle.
  cpSync(import.meta.dirname, join(input, 'runner'), { recursive: true });
  cpSync(resolve(dirname(configPath), config.fixture_archive), join(input, 'fixtures.tgz'));
  for (const revision of config.revisions) {
    execFileSync('git', [
      'archive',
      '--format=tar.gz',
      `--output=${join(input, `${revision.name}-source.tgz`)}`,
      revision.commit,
    ]);
    // Harnesses may contain version-specific source adapters. Preserve their exact bytes.
    prepareHarness(
      resolve(dirname(configPath), revision.harness_archive),
      join(input, `${revision.name}-harness.tgz`),
      revision.name,
    );
  }
  writeFileSync(join(input, 'job.json'), JSON.stringify(config, null, 2));
  writeFileSync(join(input, 'checksums.json'), JSON.stringify(await inventory(input), null, 2));
  execFileSync('tar', ['-czf', join(output, 'input.tgz'), '-C', input, '.']);
  const hash = await sha256(join(output, 'input.tgz'));
  const job = batchJob(
    config,
    readFileSync(new URL('./bootstrap.sh', import.meta.url), 'utf8'),
    hash,
  );
  writeFileSync(join(output, 'batch.json'), JSON.stringify(job, null, 2));
  print(
    JSON.stringify({
      input_sha256: hash,
      max_compute_seconds: config.max_duration_seconds * 2,
      next: `submit ${configPath} ${output}`,
      artifact_prefix: prefix,
    }),
  );
} else if (command === 'submit') {
  assert.deepEqual(
    config,
    JSON.parse(readFileSync(join(output, 'input/job.json'), 'utf8')),
    'Config changed after prepare',
  );
  const spec = JSON.parse(readFileSync(join(output, 'batch.json'), 'utf8'));
  assert.equal(
    spec.taskGroups[0].taskSpec.environment.variables.BENCH_INPUT_SHA256,
    await sha256(join(output, 'input.tgz')),
  );
  cloud(
    'storage',
    'cp',
    '--if-generation-match=0',
    join(output, 'input.tgz'),
    `${prefix}/input.tgz`,
  );
  print(
    cloud(
      'batch',
      'jobs',
      'submit',
      ...selection,
      `--config=${join(output, 'batch.json')}`,
      '--format=json(name,uid,status.state)',
    ),
  );
} else if (command === 'status') {
  print(
    cloud(
      'batch',
      'jobs',
      'describe',
      ...selection,
      '--format=json(status.state,status.runDuration,status.statusEvents,uid)',
    ),
  );
} else if (command === 'cancel') {
  print(cloud('batch', 'jobs', 'delete', ...selection, '--quiet'));
} else if (command === 'fetch') {
  mkdirSync(join(output, 'dist/attempts'), { recursive: true });
  cloud('storage', 'rsync', '--recursive', `${prefix}/attempts`, join(output, 'dist/attempts'));
  for (const attempt of readdirSync(join(output, 'dist/attempts'))) {
    const directory = join(output, 'dist/attempts', attempt);
    let complete;
    try {
      complete = JSON.parse(readFileSync(join(directory, 'complete.json'), 'utf8'));
    } catch {
      print(JSON.stringify({ attempt, complete: false }));
      continue;
    }
    assert.equal(
      complete.artifact_manifest_sha256,
      await sha256(join(directory, 'artifacts.json')),
    );
    for (const item of JSON.parse(readFileSync(join(directory, 'artifacts.json'), 'utf8'))) {
      const path = resolve(directory, item.path);
      assert(path.startsWith(`${directory}/`));
      assert.equal(await sha256(path), item.sha256, item.path);
    }
    const summary = JSON.parse(readFileSync(join(directory, 'summary.json'), 'utf8'));
    print(JSON.stringify({ attempt, complete: true, primary: summary.primary }));
  }
} else {
  throw new Error(`Unknown command: ${command}`);
}

function print(value: unknown) {
  process.stdout.write(`${value}\n`);
}
