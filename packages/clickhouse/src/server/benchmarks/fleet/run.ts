import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { access, appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { cpus, release } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';
import {
  DEFAULT_CONFIG,
  formatMix,
  parseFleetConfig,
  parseMix,
  parseWorkflowCounts,
  positiveInteger,
  type FleetConfig,
} from './config.ts';
import { thresholdGroupings } from './definitions.ts';
import { MEMORY_PROBE_IMPORT } from './memory_probe.ts';
import { formatReport, type FleetResult } from './result.ts';

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    directory: { type: 'string', default: 'test-output/workflow-fleet' },
    workflows: { type: 'string' },
    occurrences: { type: 'string', default: String(DEFAULT_CONFIG.occurrences) },
    frames: { type: 'string', default: String(DEFAULT_CONFIG.frames) },
    'files-per-frame': { type: 'string', default: String(DEFAULT_CONFIG.files_per_frame) },
    mix: { type: 'string', default: formatMix(DEFAULT_CONFIG.mix) },
    seed: { type: 'string', default: String(DEFAULT_CONFIG.seed) },
    services: { type: 'string', default: String(DEFAULT_CONFIG.services) },
    groupings: { type: 'string', default: String(DEFAULT_CONFIG.groupings) },
    output: { type: 'string', default: 'test-output/workflow-fleet.jsonl' },
    'heap-snapshot': { type: 'boolean', default: false },
    census: { type: 'boolean', default: false },
    'assert-disposal': { type: 'boolean', default: false },
    mark: { type: 'boolean', default: false },
    'release-after': { type: 'string' },
    churn: { type: 'string' },
    'sql-workers': { type: 'string', default: '0' },
    'arena-mib': { type: 'string', default: '0' },
    'old-space-mib': { type: 'string' },
  },
});
const sqlWorkers = Number(values['sql-workers']);
const arenaMiB = Number(values['arena-mib']);
assert(Number.isInteger(sqlWorkers) && sqlWorkers >= 0, '--sql-workers must be an integer ≥ 0');
assert(Number.isInteger(arenaMiB) && arenaMiB >= 0, '--arena-mib must be an integer ≥ 0');
assert(arenaMiB === 0 || sqlWorkers > 0, '--arena-mib requires --sql-workers');
const [action] = positionals;
assert(action === 'record' || action === 'measure', 'Usage: run.ts <record|measure> [options]');
const directory = resolve(values.directory);
const oldSpace =
  values['old-space-mib'] === undefined
    ? null
    : positiveInteger('old-space-mib', values['old-space-mib']);
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim() !== '';

/** Runs the worker for `count` workflows in a fresh process under the checks lock and returns its result. */
async function runWorker(
  workerAction: 'record' | 'measure',
  count: number,
  heapSnapshot: string | null,
): Promise<FleetResult> {
  const stdout = await withChecksLock(
    `workflow fleet ${workerAction} ${count}`,
    (lease) =>
      new Promise<string>((done, reject) => {
        const child = lease.spawn(
          process.execPath,
          [
            '--expose-gc',
            ...(oldSpace === null ? [] : [`--max-old-space-size=${oldSpace}`]),
            MEMORY_PROBE_IMPORT,
            fileURLToPath(new URL('./worker.ts', import.meta.url)),
            workerAction,
            directory,
            String(count),
          ],
          {
            env: {
              ...process.env,
              NOEMATA_CH_ENGINE: 'chdb',
              TZ: 'UTC',
              FLEET_HEAP_SNAPSHOT: heapSnapshot ?? '',
              FLEET_CENSUS: values.census ? '1' : '0',
              FLEET_SQL_WORKERS: String(sqlWorkers),
              FLEET_ARENA_MIB: String(arenaMiB),
              ...(values['assert-disposal'] && { FLEET_ASSERT_DISPOSAL: '1' }),
              ...(values.mark && { FLEET_MARK: '1' }),
              ...(values['release-after'] !== undefined && {
                FLEET_RELEASE_AFTER: values['release-after'],
              }),
              ...(values.churn !== undefined && { FLEET_CHURN: values.churn }),
            },
            stdio: 'pipe',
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
            reject(new Error(`Fleet worker exited ${code}`));
          }
        });
      }),
  );
  return JSON.parse(stdout.trim()) as FleetResult;
}

if (action === 'record') {
  assert(values.workflows !== undefined, 'record requires --workflows=<largest count>');
  const config: FleetConfig = {
    workflows: positiveInteger('workflows', values.workflows),
    occurrences: positiveInteger('occurrences', values.occurrences),
    frames: positiveInteger('frames', values.frames),
    files_per_frame: positiveInteger('files-per-frame', values['files-per-frame']),
    mix: parseMix(values.mix),
    seed: positiveInteger('seed', values.seed),
    services: positiveInteger('services', values.services),
    groupings: positiveInteger('groupings', values.groupings),
  };
  assert(config.occurrences >= 2, '--occurrences must be at least 2 to reach carried state');
  // Fails for a number of groupings outside the catalog.
  thresholdGroupings(config.groupings);
  await mkdir(directory, { recursive: true });
  await assert.rejects(access(join(directory, 'config.json')), 'Use a fresh recording directory');
  const { packFiles } = await import('@noemata/frames/shared/testing/pack_files.ts');
  await writeFile(join(directory, 'config.json'), JSON.stringify(config));
  await writeFile(join(directory, 'packs.json'), JSON.stringify(packFiles()));
  const result = await runWorker('record', config.workflows, null);
  const line = JSON.stringify({ revision, dirty, config, ...result });
  await writeFile(join(directory, 'complete.json'), line);
  process.stdout.write(`${formatReport([result])}\n`);
} else {
  await access(join(directory, 'complete.json'));
  const config = parseFleetConfig(await readFile(join(directory, 'config.json'), 'utf8'));
  const counts = parseWorkflowCounts(values.workflows ?? String(config.workflows));
  const largest = counts.at(-1)!;
  assert(
    largest <= config.workflows,
    `The recording serves at most ${config.workflows} workflows; record again with a larger --workflows`,
  );
  const results: FleetResult[] = [];
  for (const count of counts) {
    const heapSnapshot =
      values['heap-snapshot'] && count === largest
        ? resolve(`${values.output}.${count}.heapsnapshot`)
        : null;
    const result = await runWorker('measure', count, heapSnapshot);
    results.push(result);
    await appendFile(
      values.output,
      `${JSON.stringify({
        revision,
        dirty,
        node: process.version,
        platform: process.platform,
        architecture: process.arch,
        kernel: release(),
        cpu: cpus()[0]?.model,
        oldSpaceMiB: oldSpace,
        config,
        ...result,
      })}\n`,
    );
  }
  process.stdout.write(`${formatReport(results)}\n`);
}
