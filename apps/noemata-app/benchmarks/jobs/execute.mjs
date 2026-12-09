import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { adaptHarness } from './adapt.mjs';
import { inventory, sha256, summarize, verifyRun } from './artifacts.mjs';
import { measurementPlan, validateJob } from './plan.ts';

const destination = process.env.BENCH_OUTPUT;
assert(destination, 'BENCH_OUTPUT is required');
const root = '/home/bench';
const input = join(root, 'input');
const output = join(root, 'output');
rmSync(output, { recursive: true, force: true });
mkdirSync(output);
const config = JSON.parse(readFileSync(join(input, 'job.json'), 'utf8'));
validateJob(config);
assert.equal(process.versions.node, config.node_version);
/** @param {string} cmd @param {string[]} args @param {import("node:child_process").ExecFileSyncOptions} options */
const run = (cmd, args, options = {}) =>
  execFileSync(cmd, args, { cwd: root, stdio: 'inherit', ...options });
/** @param {string} name @param {unknown} value */
const save = (name, value) => writeFileSync(join(output, name), JSON.stringify(value, null, 2));
const upload = () => run('gcloud', ['storage', 'rsync', '--recursive', output, destination]);
/** @type {import("./types.ts").MeasurementResult[]} */
const rows = [];
let current = 'setup';
try {
  const inputs = JSON.parse(readFileSync(join(input, 'checksums.json'), 'utf8'));
  for (const file of inputs) {
    assert.equal(await sha256(join(input, file.path)), file.sha256);
  }
  cpSync(join(input, 'job.json'), join(output, 'job.json'));
  save('environment.json', {
    versions: process.versions,
    attempt: process.env.BENCH_ATTEMPT,
    input_sha256: process.env.BENCH_INPUT_SHA256,
    cpu: readFileSync('/proc/cpuinfo', 'utf8'),
    meminfo: readFileSync('/proc/meminfo', 'utf8'),
    kernel: execFileSync('uname', ['-a'], { encoding: 'utf8' }),
    os: readFileSync('/etc/os-release', 'utf8'),
    clock_ticks: execFileSync('getconf', ['CLK_TCK'], { encoding: 'utf8' }).trim(),
    pacing_ms: config.pacing_ms,
    atomics: 'default',
  });
  for (const revision of config.revisions) {
    const repo = join(root, revision.name);
    rmSync(repo, { recursive: true, force: true });
    mkdirSync(repo);
    for (const file of [
      `${revision.name}-source.tgz`,
      'fixtures.tgz',
      `${revision.name}-harness.tgz`,
    ]) {
      run('tar', ['-xzf', join(input, file), '-C', repo]);
    }
    adaptHarness(repo);
    run('git', ['init', '-q'], { cwd: repo });
    const key = `${config.node_version}-${config.pnpm_version}-${await sha256(join(repo, 'pnpm-lock.yaml'))}`;
    const cache = `gs://${config.bucket}/cache/${key}.tgz`;
    const store = join(root, 'pnpm-store');
    mkdirSync(store, { recursive: true });
    try {
      run('gcloud', ['storage', 'cp', cache, join(root, 'cache.tgz')]);
      run('tar', ['-xzf', join(root, 'cache.tgz'), '-C', store]);
    } catch {
      print('Dependency cache unavailable; fetching pinned dependencies.');
    }
    run('pnpm', ['install', '--frozen-lockfile', '--ignore-scripts', '--store-dir', store], {
      cwd: repo,
    });
    run('tar', ['-czf', join(root, 'cache.tgz'), '-C', store, '.']);
    // Cache writes are optional; only the first complete writer creates the object.
    try {
      run('gcloud', ['storage', 'cp', '--if-generation-match=0', join(root, 'cache.tgz'), cache]);
    } catch {
      print('Dependency cache not written.');
    }
    run('ln', ['-sfn', '../packages/workers/node_modules', join(repo, 'bench/node_modules')]);
    run(process.execPath, ['bench/build.mjs'], { cwd: repo });
    const build = join(output, revision.name, 'build');
    mkdirSync(build, { recursive: true });
    for (const file of [
      'sql_worker.mjs',
      'sql_worker.mjs.map',
      'telemetry_worker.mjs',
      'telemetry_worker.mjs.map',
      'register.mjs',
      'run.mjs',
      'build.mjs',
      'collect-worker.mjs',
      'profile-worker.mjs',
      'diagnostics.mjs',
      'delivery.mjs',
    ]) {
      cpSync(join(repo, 'bench', file), join(build, file));
    }
  }
  for (const measurement of measurementPlan(config)) {
    current = `${measurement.revision}/${measurement.label}`;
    save('status.json', {
      state: 'running',
      current,
      completed: rows.length,
      attempt: process.env.BENCH_ATTEMPT,
    });
    upload();
    const repo = join(root, measurement.revision);
    try {
      run(
        process.execPath,
        ['bench/run.mjs', 'current', measurement.mode, String(config.ticks), measurement.label],
        {
          cwd: repo,
          env: {
            ...process.env,
            BENCH_PACING_MS: String(config.pacing_ms),
            BENCH_DIAGNOSTICS: measurement.diagnostic ? '1' : '0',
          },
        },
      );
    } finally {
      const artifacts = join(repo, 'bench/runs', measurement.label);
      cpSync(artifacts, join(output, current), { recursive: true });
    }
    const row = await verifyRun(join(output, current), measurement);
    assert.equal(row.occurrences, config.ticks * 10);
    if (rows.length) {
      assert.equal(row.verification, rows[0].verification, 'Different replay output');
    }
    for (const file of readdirSync(join(output, current)).filter((file) =>
      file.endsWith('.heapsnapshot'),
    )) {
      run('gzip', ['-n', join(output, current, file)]);
    }
    rows.push(row);
    save('summary.json', { runs: rows, primary: summarize(rows) });
    save('status.json', {
      state: 'running',
      current,
      completed: rows.length,
      attempt: process.env.BENCH_ATTEMPT,
    });
    upload();
  }
  save('status.json', {
    state: 'complete',
    completed: rows.length,
    attempt: process.env.BENCH_ATTEMPT,
  });
  save('artifacts.json', await inventory(output));
  upload();
  // This marker is written only after all artifacts and their inventory are uploaded.
  save('complete.json', {
    attempt: process.env.BENCH_ATTEMPT,
    artifact_manifest_sha256: await sha256(join(output, 'artifacts.json')),
  });
  run('gcloud', [
    'storage',
    'cp',
    join(output, 'complete.json'),
    `${process.env.BENCH_OUTPUT}/complete.json`,
  ]);
} catch (error) {
  save('status.json', {
    state: 'failed',
    current,
    completed: rows.length,
    error: String(error),
    attempt: process.env.BENCH_ATTEMPT,
  });
  try {
    upload();
  } catch (uploadError) {
    process.stderr.write(`${uploadError}\n`);
  }
  throw error;
}

/** @param {unknown} value */
function print(value) {
  process.stdout.write(`${value}\n`);
}
