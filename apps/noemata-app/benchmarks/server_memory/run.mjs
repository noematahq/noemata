/* eslint-disable no-console -- Benchmark output is the machine-readable result. */
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, readFile, writeFile, appendFile, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  schedulePhase,
  parseWorkflowDuration,
} from '@noemata/workflows/server/scheduler/schedule_math.ts';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';

const [mode = 'idle', label = mode, countText = '1', profile = ''] = process.argv.slice(2);
assert(
  ['idle', 'pages', 'catalog', 'workflow', 'workflow-inline', 'workflow-sql-inline'].includes(mode),
);
const count = Number(countText);
assert(Number.isSafeInteger(count) && count > 0);
const directory = resolve('test-output/server-memory', label);

const fixture = `/fixtures/${mode === 'workflow-sql-inline' ? 'workflow' : mode}`;
const name = 'noemata-memory-run';
const measurement = '/measurement';
let ownsContainer = false;
const exec = promisify(execFile);
/** @param {string[]} args */
const docker = async (...args) =>
  (await exec('docker', args, { maxBuffer: 32 * 1024 * 1024 })).stdout;
/** @type {{name: string, time: number}[]} */
const phases = [];
let started = 0;
let log = '';
/** @type {{code: number | null, signal: NodeJS.Signals | null} | null} */
let serverExit = null;
const lifetime = new AbortController();
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => lifetime.abort());
}
/** @param {string} name */
async function phase(name) {
  phases.push({ name, time: Date.now() });
  await writeFile(join(directory, 'phases.json'), JSON.stringify(phases));
  console.log(`${label}: ${name}`);
}
/** @param {() => boolean | Promise<boolean>} predicate */
async function until(predicate, timeout = 90000) {
  const deadline = Date.now() + timeout;
  while (!(await predicate())) {
    lifetime.signal.throwIfAborted();
    assert(!serverExit, `Server exited: ${JSON.stringify(serverExit)}\n${log.slice(-5000)}`);
    assert(Date.now() < deadline, `Timed out\n${log.slice(-5000)}`);
    await delay(500, null, { signal: lifetime.signal });
  }
}
/** @param {string} id @param {string} action */
async function command(id, action) {
  await docker(
    'exec',
    name,
    'node',
    '-e',
    `require('fs').writeFileSync('${measurement}/command.tmp',JSON.stringify({id:${JSON.stringify(id)},action:${JSON.stringify(action)}}));require('fs').renameSync('${measurement}/command.tmp','${measurement}/command.json')`,
  );
}
/** @typedef {{time: number} & Record<string, string | number | undefined>} RunOutcome */
let lastLogSize = -1;
/** @type {RunOutcome[]} */
let latestRuns = [];
/** @returns {Promise<RunOutcome[]>} */
async function runs() {
  const { size } = await stat('test-output/server-memory/otlp.jsonl');
  if (size === lastLogSize) {
    return latestRuns;
  }
  lastLogSize = size;
  const lines = (await readFile('test-output/server-memory/otlp.jsonl', 'utf8'))
    .trim()
    .split('\n')
    .filter(Boolean);
  latestRuns = lines.flatMap((line) => {
    const request = JSON.parse(line);
    if (
      request.time < started ||
      !request.url.endsWith('/logs') ||
      !request.contentType?.includes('json')
    ) {
      return [];
    }
    /** @type {import('./types.ts').LogEnvelope} */
    let body;
    try {
      body = JSON.parse(request.body);
    } catch {
      return [];
    }
    return (body.resourceLogs ?? []).flatMap((resource) =>
      (resource.scopeLogs ?? []).flatMap((scope) =>
        (scope.logRecords ?? []).flatMap((record) => {
          const attrs = Object.fromEntries(
            (record.attributes ?? []).map(({ key, value }) => [
              key,
              value.stringValue ?? value.intValue ?? value.doubleValue,
            ]),
          );
          return record.eventName === 'noemata.workflow.run'
            ? [{ time: request.time, ...attrs }]
            : [];
        }),
      ),
    );
  });
  return latestRuns;
}
await withChecksLock(`server-memory ${label}`, async () => {
  await mkdir(directory, { recursive: false });
  try {
    if (mode.startsWith('workflow') && count === 1) {
      const packs = JSON.parse(await readFile('test-output/server-memory/packs.json', 'utf8'));
      const definition = JSON.parse(packs['@frames/@opentelemetry/detectors.workflows.json'])
        .workflows.service_error_rate;
      const interval = parseWorkflowDuration(definition.schedule.every);
      const phaseMs = schedulePhase(
        definition.schedule,
        '@frames/@opentelemetry/detectors.workflows.json#service_error_rate',
      );
      const next = interval - ((Date.now() - phaseMs) % interval);
      if (next < 85000) {
        console.log(
          `${label}: waiting ${Math.ceil(next / 1000)}s to leave one occurrence in the observation window`,
        );
        await delay(next + 2000, null, { signal: lifetime.signal });
      }
    }
    started = Date.now();
    await docker(
      'run',
      '-d',
      '--name',
      name,
      '--network',
      'noemata-memory-d740',
      '--memory=8g',
      '--memory-swap=8g',
      '--cpuset-cpus=0-7',
      '-p',
      '127.0.0.1:13264:3210',
      'noemata-memory-runtime:d740',
      'sleep',
      'infinity',
    );
    ownsContainer = true;
    await docker('exec', name, 'mkdir', measurement);
    if (mode === 'workflow-sql-inline') {
      await docker(
        'exec',
        name,
        'node',
        '-e',
        `const fs=require('fs');const path='${fixture}/config/server/server.yml';const config=JSON.parse(fs.readFileSync(path));config.workers={server:{kinds:{sql:{enabled:false}}}};fs.writeFileSync(path,JSON.stringify(config))`,
      );
    }
    const args = [
      'exec',
      '-e',
      `NOEMATA_PROJECT_DIR=${fixture}`,
      '-e',
      `MEMORY_BENCHMARK_DIR=${measurement}`,
      '-e',
      'NODE_OPTIONS=--import=/app/probe.mjs',
      ...(profile ? ['-e', 'MEMORY_BENCHMARK_PROFILE=1'] : []),
      name,
      'node',
      '/app/vendor/app/.build/server/start.mjs',
    ];
    const server = spawn('docker', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    serverExit = null;
    server.on('exit', (code, signal) => {
      serverExit = { code, signal };
    });
    server.stdout.on('data', (data) => {
      log += data;
    });
    server.stderr.on('data', (data) => {
      log += data;
    });
    await until(() => log.includes('[noemata:ready]'));
    await phase('ready');
    if (profile) {
      await command('workload', 'start');
    }
    if (mode === 'pages') {
      await delay(30000, null, { signal: lifetime.signal });
      await phase('idle-before-pages');
      const { epoch } = JSON.parse(await readFile('test-output/server-memory/seed.json', 'utf8'));
      const browser = spawn(
        'docker',
        [
          'exec',
          'noemata-memory-browser',
          'node',
          '/browser/browser.mjs',
          `http://${name}:3210`,
          String(epoch),
          '/browser/samples.json',
        ],
        { stdio: ['ignore', 'pipe', 'pipe'] },
      );
      let output = '';
      let errors = '';
      browser.stdout.on('data', (data) => {
        output += data;
      });
      browser.stderr.on('data', (data) => {
        errors += data;
      });
      const abort = () => browser.kill('SIGTERM');
      lifetime.signal.addEventListener('abort', abort, { once: true });
      const code = await new Promise((resolve) => browser.once('exit', resolve));
      lifetime.signal.removeEventListener('abort', abort);
      await writeFile(join(directory, 'browser.jsonl'), output);
      await writeFile(join(directory, 'browser.stderr'), errors);
      assert.equal(code, 0, errors);
      await docker(
        'cp',
        'noemata-memory-browser:/browser/samples.json',
        join(directory, 'browser-samples.json'),
      );
      await phase('pages-completed');
    } else if (mode.startsWith('workflow')) {
      await until(async () => (await runs()).length >= 1, 120000);
      await phase('first-occurrence');
      await until(async () => (await runs()).length >= count, Math.max(120000, count * 330000));
      await phase('occurrences-completed');
    }
    await delay(60000, null, { signal: lifetime.signal });
    await phase('idle-after');
    if (profile) {
      await command('workload', 'stop');
      await delay(1500);
      await command('retained', 'snapshot');
      await until(
        async () =>
          (await docker('exec', name, 'cat', `${measurement}/commands.jsonl`)).includes(
            '"action":"snapshot","threadId":0',
          ),
        120000,
      );
      await phase('snapshot-completed');
    }
    const outcomes = await runs();
    await writeFile(join(directory, 'outcomes.json'), JSON.stringify(outcomes));
    if (mode.startsWith('workflow')) {
      assert.equal(outcomes.length, count);
      for (const outcome of outcomes) {
        assert.equal(outcome['run.evaluated_rows'], 16);
      }
      assert(
        outcomes.every((row) => row['run.outcome'] === 'completed'),
        JSON.stringify(outcomes),
      );
    } else {
      assert.equal(outcomes.length, 0);
    }
  } finally {
    await writeFile(join(directory, 'server.log'), log);
    if (ownsContainer) {
      await docker('cp', `${name}:${measurement}/.`, directory).catch(() => {});
      await docker('cp', `${name}:${fixture}/fixture.json`, join(directory, 'fixture.json')).catch(
        () => {},
      );
      await docker('inspect', name)
        .then((text) => writeFile(join(directory, 'container.json'), text))
        .catch(() => {});
      await docker('rm', '-f', name).catch(() => {});
    }
    lifetime.abort();
  }
});
await appendFile(
  'test-output/server-memory/completed.jsonl',
  JSON.stringify({ mode, label, profile, started, finished: Date.now(), phases }) + '\n',
);

await delay(2000);
