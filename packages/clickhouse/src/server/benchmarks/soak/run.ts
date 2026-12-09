import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isAbsolute, resolve, join } from 'node:path';
import { readFile, writeFile, mkdir, appendFile, access, copyFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { cpus, release } from 'node:os';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';
import { CONTROL_CASES, controlFiles } from './control_config.ts';
import { DEFAULT_CONFIG, DETECTORS, scenarioFiles, type SoakConfig } from './config.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    detectors: { type: 'string' },
    control: { type: 'string' },
    'idle-ms': { type: 'string', default: '30000' },
    'sql-workers': { type: 'string', default: '0' },
    'arena-mib': { type: 'string', default: '0' },
    'idle-worker': { type: 'boolean', default: false },
    'worker-young-mib': { type: 'string' },
    buffers: { type: 'string' },
    'pacing-ms': { type: 'string', default: '0' },
    telemetry: { type: 'string', default: 'none' },
    'warmup-ticks': { type: 'string', default: '0' },
    'retain-publications': { type: 'boolean', default: false },
    'retain-task-buffers': { type: 'boolean', default: false },
    owners: { type: 'string', default: '10' },
    views: { type: 'string', default: 'shared' },
    'linux-container': { type: 'string' },
    directory: { type: 'string', default: 'test-output/workflow-soak' },
    ticks: { type: 'string', default: String(DEFAULT_CONFIG.ticks) },
    services: { type: 'string', default: String(DEFAULT_CONFIG.services) },
    concurrency: { type: 'string', default: String(DEFAULT_CONFIG.concurrency) },
    samples: { type: 'string', default: '1' },
    'sample-offset': { type: 'string', default: '0' },
    variant: { type: 'string', default: 'baseline' },
    output: { type: 'string', default: 'test-output/workflow-soak.jsonl' },
    profile: { type: 'boolean', default: false },
    diagnostics: { type: 'boolean', default: false },
    'native-profile': { type: 'string' },
    'heap-snapshots': { type: 'boolean', default: false },
    source: { type: 'string' },
    timeline: { type: 'string' },
    'old-space-mib': { type: 'string' },
    'sampling-interval': { type: 'string', default: String(16 * 1024 * 1024) },
  },
});
const [action] = positionals;
const sampleOffset = Number(values['sample-offset']);
assert(Number.isInteger(sampleOffset) && sampleOffset >= 0);
assert(action === 'record' || action === 'measure' || action === 'empty' || action === 'rebind');
assert(
  [
    'baseline',
    'scope',
    'placeholders',
    'runtime',
    'lookup',
    'requested-bindings',
    'planning-allocations',
    'combined',
    'all',
  ].includes(values.variant),
);
assert(action === 'measure' || values.variant === 'baseline');
assert(
  values.buffers === undefined ||
    (action === 'measure' && (values.buffers === 'natural' || values.buffers === 'floor')),
);
assert(
  !values['idle-worker'] || (action === 'measure' && Number(values['sql-workers']) > 0),
  '--idle-worker requires measure and --sql-workers',
);
assert(
  values['worker-young-mib'] === undefined ||
    (Number.isSafeInteger(Number(values['worker-young-mib'])) &&
      Number(values['worker-young-mib']) > 0),
  '--worker-young-mib must be a positive integer',
);
assert(!values.profile || (values.variant !== 'all' && values.samples === '1'));
assert(
  !values.diagnostics ||
    (action === 'measure' && values.variant !== 'all' && values.samples === '1' && !values.profile),
);
assert(!values['heap-snapshots'] || values.diagnostics);
const nativeProfile = values['native-profile'];
assert(nativeProfile === undefined || nativeProfile === 'perf' || nativeProfile === 'heaptrack');
assert(
  !nativeProfile || (values['linux-container'] && values.diagnostics && !values['heap-snapshots']),
);
const source = values.source === undefined ? null : resolve(values.source);
assert(
  (action !== 'empty' && action !== 'rebind') || source !== null,
  'Derived recording requires --source',
);
const telemetry = values.telemetry;
assert(
  telemetry === 'none' || telemetry === 'inline' || telemetry === 'worker',
  `Unknown telemetry mode ${telemetry}`,
);
assert(telemetry === 'none' || action === 'measure', 'Telemetry delivery replays a recording');
const directory = resolve(values.directory);
const config: SoakConfig = {
  ticks: Number(values.ticks),
  services: Number(values.services),
  concurrency: Number(values.concurrency),
};
assert(Object.values(config).every((value) => Number.isInteger(value) && value > 0));
assert(config.services >= 2);
if (values.control !== undefined) {
  const name = CONTROL_CASES.find((name) => name === values.control);
  assert(name, `Unknown control ${values.control}`);
  assert((action === 'record' || action === 'measure') && values.detectors === undefined);
  assert(values.variant === 'baseline' && !values.profile && !values['heap-snapshots']);
  const idleMs = Number(values['idle-ms']);
  assert(Number.isInteger(idleMs) && idleMs >= 0);
  config.control = { name, idleMs };
}
if (values.detectors !== undefined) {
  const detectors = values.detectors.split(',').map((name) => {
    const detector = DETECTORS.find((entry) => entry === name);
    assert(detector, `Unknown detector ${name}`);
    return detector;
  });
  const owners = Number(values.owners);
  assert(Number.isInteger(owners) && owners > 0);
  assert(values.views === 'shared' || values.views === 'separate');
  assert(config.concurrency === 1, 'Identical-query matrix cases require serial execution');
  assert(values.timeline === undefined || values.timeline === 'global');
  config.matrix = {
    detectors,
    owners,
    views: values.views,
    ...(values.timeline === 'global' ? { timeline: 'global' } : {}),
  };
}
assert(
  !values['linux-container'] || action === 'measure',
  'Record on the host before Linux replay',
);
if (action !== 'measure') {
  await mkdir(directory, { recursive: true });
  await assert.rejects(access(join(directory, 'config.json')), 'Use a fresh recording directory');
  if (action === 'empty') {
    await access(join(source!, 'complete.json'));
    await Promise.all(
      ['config.json', 'packs.json', 'catalog.bin'].map((name) =>
        copyFile(join(source!, name), join(directory, name)),
      ),
    );
  } else {
    const { packFiles } = await import('@noemata/frames/shared/testing/pack_files.ts');
    if (action === 'rebind') {
      await access(join(source!, 'complete.json'));
      await copyFile(join(source!, 'catalog.bin'), join(directory, 'catalog.bin'));
    }
    await writeFile(join(directory, 'config.json'), JSON.stringify(config));
    await writeFile(
      join(directory, 'packs.json'),
      JSON.stringify(
        config.control
          ? controlFiles(packFiles(), config.control)
          : scenarioFiles(packFiles(), config),
      ),
    );
  }
} else {
  await access(join(directory, 'complete.json'));
}
const recordedConfig = JSON.parse(
  await readFile(join(directory, 'config.json'), 'utf8'),
) as SoakConfig;
const workerFile = recordedConfig.control ? 'control_worker.ts' : 'worker.ts';
if (recordedConfig.control) {
  assert(values.variant === 'baseline' && !values.profile && !values['heap-snapshots']);
  assert(action === 'record' || action === 'measure');
}
const expected =
  action === 'measure'
    ? (JSON.parse(await readFile(join(directory, 'complete.json'), 'utf8')) as {
        verification: string;
        occurrences: number;
        queries: number;
        emittedRecords: number;
        emittedMetrics: number;
      })
    : null;
const inputHash = createHash('sha256')
  .update(await readFile(join(directory, 'config.json')))
  .update(await readFile(join(directory, 'packs.json')))
  .digest('hex');
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';
let sourceHash: string | null = null;
if (values['linux-container']) {
  assert(!isAbsolute(values.directory) && !isAbsolute(values.output));
  assert(!values.directory.split('/').includes('..') && !values.output.split('/').includes('..'));
}
function verifyLinuxSources(container: string): string {
  const paths = execFileSync(
    'git',
    ['ls-files', '-z', 'packages', 'apps', 'pnpm-lock.yaml', 'package.json'],
    { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 },
  )
    .split('\0')
    .filter(Boolean);
  const manifest = paths
    .map((path) => `${createHash('sha256').update(readFileSync(path)).digest('hex')}  ${path}\n`)
    .join('');
  execFileSync('docker', ['exec', '-i', container, 'sha256sum', '--check', '--status'], {
    input: manifest,
  });
  return createHash('sha256').update(manifest).digest('hex');
}

const controller = new AbortController();
let activeLinuxPID: string | null = null;
const abort = () => {
  if (activeLinuxPID !== null && values['linux-container']) {
    // The checks lock re-raises termination signals, so stop the container worker synchronously.
    execFileSync(
      'docker',
      [
        'exec',
        values['linux-container'],
        'sh',
        '-c',
        'touch "$1.cancel"; if [ -r "$1" ]; then read -r pid < "$1"; kill -TERM -"$pid" 2>/dev/null || true; rm -f "$1" "$1.cancel"; fi',
        'soak',
        activeLinuxPID,
      ],
      { timeout: 30_000 },
    );
    activeLinuxPID = null;
  }
  controller.abort();
};
process.once('SIGINT', abort);
process.once('SIGTERM', abort);
try {
  const samples = action !== 'measure' ? 1 : Number(values.samples);
  assert(Number.isInteger(samples) && samples > 0);
  const variants =
    values.variant === 'all'
      ? ['baseline', 'scope', 'placeholders', 'runtime', 'lookup', 'combined']
      : [values.variant];
  for (let sample = 0; sample < samples; sample++) {
    for (let index = 0; index < variants.length; index++) {
      const variant = variants[(index + sample) % variants.length]!;
      const linux = values['linux-container'];
      const pidPath = `/tmp/noemata-soak-${randomUUID()}.pid`;
      const stdout = await withChecksLock(`workflow RSS ${action} ${variant}`, (lease) =>
        new Promise<string>((done, reject) => {
          if (linux) {
            sourceHash = verifyLinuxSources(linux);
          }
          const workerEnvironment = {
            NOEMATA_CH_ENGINE: 'chdb',
            TZ: 'UTC',
            SOAK_VARIANT: variant,
            SOAK_SQL_WORKERS: values['sql-workers'],
            SOAK_ARENA_MIB: values['arena-mib'],
            SOAK_IDLE_WORKER: values['idle-worker'] ? '1' : '0',
            SOAK_WORKER_YOUNG_MIB: values['worker-young-mib'] ?? '',
            SOAK_BUFFERS: values.buffers ?? '',
            SOAK_PACING_MS: values['pacing-ms'],
            SOAK_TELEMETRY: telemetry,
            SOAK_WARMUP_TICKS: values['warmup-ticks'],
            SOAK_RETAIN_PUBLICATIONS: values['retain-publications'] ? '1' : '0',
            SOAK_EMPTY_SOURCE: source ?? '',
            SOAK_SAMPLING_INTERVAL: values['sampling-interval'],
            SOAK_PROFILE: values.profile ? '1' : '0',
            SOAK_PROFILE_PATH: linux
              ? `/work/${values.output}.heapprofile`
              : `${resolve(values.output)}.heapprofile`,
            SOAK_DIAGNOSTICS_PATH: values.diagnostics
              ? linux
                ? `/work/${values.output}.diagnostics`
                : `${resolve(values.output)}.diagnostics`
              : '',
            SOAK_HEAP_SNAPSHOTS: values['heap-snapshots'] ? '1' : '0',
            SOAK_NATIVE_PATH: nativeProfile ? `/work/${values.output}.native` : '',
          };
          activeLinuxPID = linux ? pidPath : null;
          const child = lease.spawn(
            linux ? 'docker' : process.execPath,
            [
              ...(linux
                ? [
                    'exec',
                    ...Object.entries(workerEnvironment).flatMap(([key, value]) => [
                      '--env',
                      `${key}=${value}`,
                    ]),
                    linux,
                    'setsid',
                    '--wait',
                    'sh',
                    '-c',
                    'echo $$ > "$1"; if [ -f "$1.cancel" ]; then rm -f "$1" "$1.cancel"; exit 1; fi; shift; exec "$@"',
                    'soak',
                    pidPath,
                    ...(nativeProfile
                      ? [
                          'sh',
                          '/work/packages/clickhouse/src/server/benchmarks/soak/native_profile.sh',
                          nativeProfile,
                        ]
                      : []),
                    'node',
                  ]
                : []),
              '--expose-gc',
              ...(nativeProfile
                ? [
                    '--perf-basic-prof-only-functions',
                    '--interpreted-frames-native-stack',
                    '--import',
                    '/work/packages/clickhouse/src/server/benchmarks/soak/native_memory.ts',
                  ]
                : []),
              ...(values['old-space-mib'] === undefined
                ? []
                : [`--max-old-space-size=${values['old-space-mib']}`]),
              '--import',
              linux
                ? '/work/packages/clickhouse/src/server/benchmarks/soak/prototypes/register.ts'
                : fileURLToPath(new URL('./prototypes/register.ts', import.meta.url)),
              ...(values['retain-task-buffers']
                ? [
                    '--import',
                    linux
                      ? '/work/packages/clickhouse/src/server/benchmarks/soak/retain_task_buffers.ts'
                      : fileURLToPath(new URL('./retain_task_buffers.ts', import.meta.url)),
                  ]
                : []),
              ...(values.buffers === undefined
                ? []
                : [
                    '--import',
                    linux
                      ? '/work/packages/clickhouse/src/server/benchmarks/soak/buffer_accounting_register.ts'
                      : fileURLToPath(new URL('./buffer_accounting_register.ts', import.meta.url)),
                  ]),
              linux
                ? `/work/packages/clickhouse/src/server/benchmarks/soak/${workerFile}`
                : fileURLToPath(new URL(`./${workerFile}`, import.meta.url)),
              action,
              linux ? `/work/${values.directory}` : directory,
            ],
            {
              env: { ...process.env, ...workerEnvironment },
              stdio: 'pipe',
              signal: controller.signal,
            },
          );
          child.stderr.pipe(process.stderr, { end: false });
          let output = '';
          child.stdout.on('data', (chunk: Buffer) => {
            output += chunk.toString();
          });
          child.once('error', reject);
          child.once('close', (code) => {
            if (code === 0) {
              done(output);
            } else {
              reject(new Error(`Soak exited ${code}`));
            }
          });
        }).finally(() => {
          activeLinuxPID = null;
          if (linux) {
            execFileSync(
              'docker',
              [
                'exec',
                linux,
                'sh',
                '-c',
                controller.signal.aborted
                  ? 'if [ -r "$1" ]; then read -r pid < "$1"; kill -TERM -"$pid" 2>/dev/null || true; rm -f "$1"; fi'
                  : 'rm -f "$1"',
                'soak',
                pidPath,
              ],
              { timeout: 30_000 },
            );
          }
        }),
      );
      const result: unknown = JSON.parse(stdout.trim());
      assert(result && typeof result === 'object');
      if (expected !== null) {
        const keys: (keyof typeof expected)[] = [
          'occurrences',
          'queries',
          'emittedRecords',
          'emittedMetrics',
        ];
        // Delivered batches leave no records in the outcomes that `verification` hashes.
        if (telemetry === 'none') {
          keys.unshift('verification');
        }
        for (const key of keys) {
          assert(key in result);
          assert.equal(Reflect.get(result, key), expected[key], `Recording ${key}`);
        }
      }
      const line = JSON.stringify({
        revision,
        dirty,
        sourceHash,
        inputHash,
        recordingHash:
          action === 'measure'
            ? createHash('sha256')
                .update(await readFile(join(directory, 'complete.json')))
                .digest('hex')
            : null,
        node: process.version,
        platform: process.platform,
        kernel: release(),
        architecture: process.arch,
        cpu: cpus()[0]?.model,
        variant,
        profile: values.profile,
        diagnostics: values.diagnostics,
        nativeProfile: nativeProfile ?? null,
        samplingInterval: values.profile ? Number(values['sampling-interval']) : null,
        oldSpaceMiB: values['old-space-mib'] === undefined ? null : Number(values['old-space-mib']),
        sample: sample + sampleOffset,
        ...result,
      });
      if (action !== 'measure') {
        await writeFile(join(directory, 'complete.json'), line);
      } else {
        await appendFile(values.output, `${line}\n`);
      }
      process.stdout.write(`${line}\n`);
    }
  }
} finally {
  controller.abort();
  process.off('SIGINT', abort);
  process.off('SIGTERM', abort);
}
