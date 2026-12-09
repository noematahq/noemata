import assert from 'node:assert/strict';
import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';
import { parseWorkflowCounts, positiveInteger } from './config.ts';
import { MEMORY_PROBE_IMPORT } from './memory_probe.ts';
import { formatOwnerCounts, type FleetOwnerCounts } from './owner_report.ts';
import { formatReport, type FleetResult } from './result.ts';

/**
 * The attribution loop: replays a recording at a few counts, verifies every
 * outcome against it, writes a heap snapshot per count, and attributes each
 * snapshot to the owners of workflow engine state with `attribute.ts`.
 *
 * With `--owner-counts`, each run instead counts the node cache entries, the
 * lookups by owner bracket, and the prepared statements (`owner_accounting.ts`),
 * and the loop prints those counts. The recorder holds every interned node,
 * so such a run writes no snapshot.
 *
 * Each worker run holds the checks lock, as `run.ts measure` does. The
 * attribution runs without it: it reads snapshot files and measures nothing.
 */
const { values } = parseArgs({
  options: {
    directory: { type: 'string', default: 'test-output/workflow-fleet' },
    workflows: { type: 'string', default: '200' },
    output: { type: 'string', default: 'test-output/fleet-evaluate' },
    'sql-workers': { type: 'string', default: '2' },
    'old-space-mib': { type: 'string', default: '8192' },
    class: { type: 'string', multiple: true, default: [] },
    profile: { type: 'boolean', default: false },
    'owner-counts': { type: 'boolean', default: false },
    'assert-disposal': { type: 'boolean', default: false },
  },
});
const directory = resolve(values.directory);
const outputDirectory = resolve(values.output);
const counts = parseWorkflowCounts(values.workflows);
const sqlWorkers = Number(values['sql-workers']);
assert(Number.isInteger(sqlWorkers) && sqlWorkers >= 0, '--sql-workers must be an integer ≥ 0');
const oldSpace = positiveInteger('old-space-mib', values['old-space-mib']);
await access(join(directory, 'complete.json'));
await mkdir(outputDirectory, { recursive: true });

/** The arguments that run `script` in a fresh Node process with the heap limit of `--old-space-mib`. */
function nodeArguments(
  flags: readonly string[],
  script: string,
  args: readonly string[],
): string[] {
  return [`--max-old-space-size=${oldSpace}`, ...flags, script, ...args];
}

/** Writes the standard error of `child` to `stderr` and resolves with its standard output. */
function output(
  child: ChildProcessByStdio<null, Readable, Readable>,
  script: string,
  stderr: string,
): Promise<string> {
  return new Promise((done, reject) => {
    let text = '';
    let errors = '';
    child.stdout.on('data', (chunk: Buffer) => {
      text += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      errors += chunk.toString();
    });
    child.once('error', reject);
    child.once('close', (code) => {
      void writeFile(stderr, errors).then(() => {
        if (code === 0) {
          done(text);
        } else {
          reject(new Error(`${script} exited ${code}; see ${stderr}:\n${errors.slice(-2000)}`));
        }
      }, reject);
    });
  });
}

const worker = fileURLToPath(new URL('./worker.ts', import.meta.url));
const attribute = fileURLToPath(new URL('./attribute.ts', import.meta.url));
const results: FleetResult[] = [];
const ownerCounts: FleetOwnerCounts[] = [];
for (const count of counts) {
  const startedAt = performance.now();
  const snapshot = join(outputDirectory, `${count}.heapsnapshot`);
  const owners = join(outputDirectory, `${count}.owners.json`);
  const stdout = await withChecksLock(`workflow fleet evaluate ${count}`, (lease) =>
    output(
      lease.spawn(
        process.execPath,
        nodeArguments(['--expose-gc', MEMORY_PROBE_IMPORT], worker, [
          'measure',
          directory,
          String(count),
        ]),
        {
          env: {
            ...process.env,
            NOEMATA_CH_ENGINE: 'chdb',
            TZ: 'UTC',
            ...(values['owner-counts']
              ? { FLEET_HEAP_SNAPSHOT: '', FLEET_OWNER_COUNTS: owners }
              : { FLEET_HEAP_SNAPSHOT: snapshot }),
            FLEET_CENSUS: '0',
            FLEET_SQL_WORKERS: String(sqlWorkers),
            FLEET_ARENA_MIB: '0',
            ...(values['assert-disposal'] && { FLEET_ASSERT_DISPOSAL: '1' }),
            ...(values.profile && {
              FLEET_PROFILE_TICK: '1',
              FLEET_PROFILE_PREFIX: join(outputDirectory, String(count)),
            }),
          },
          stdio: 'pipe',
        },
      ),
      worker,
      join(outputDirectory, `${count}.stderr.log`),
    ),
  );
  const result = JSON.parse(stdout.trim()) as FleetResult;
  await writeFile(join(outputDirectory, `${count}.json`), stdout);
  results.push(result);
  if (values['owner-counts']) {
    ownerCounts.push(JSON.parse(await readFile(owners, 'utf8')) as FleetOwnerCounts);
  }
  process.stdout.write(
    `${count} workflows: outcomes match the recording (${((performance.now() - startedAt) / 1000).toFixed(0)} s)\n`,
  );
}
if (values['owner-counts']) {
  process.stdout.write(`\n${formatOwnerCounts(ownerCounts)}\n`);
} else {
  process.stdout.write(`\n${formatReport(results)}\n\n`);
  process.stdout.write(
    await output(
      spawn(
        process.execPath,
        nodeArguments([], attribute, [
          ...counts.map((count) => `${count}:${join(outputDirectory, `${count}.heapsnapshot`)}`),
          ...values.class.map((name) => `--class=${name}`),
        ]),
        { stdio: ['ignore', 'pipe', 'pipe'] },
      ),
      attribute,
      join(outputDirectory, 'attribute.stderr.log'),
    ),
  );
}
