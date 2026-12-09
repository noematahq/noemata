import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { SILENT_LOGGER } from '@noemata/telemetry/logger';
import { DeploymentPlan } from '@noemata/cwd/deployment/plan';
import { SERVED_SCHEMA_VERSIONS } from '@noemata/cwd/deployment/schema_version';
import type { FrameWorkspace } from '@noemata/frames/shared/store/open_layered_frame_store.ts';
import type {
  CommandRunEvent,
  CommandRunner,
} from '@noemata/frames/shared/commands/command_runner.ts';
import { Table } from '@noemata/table/table.ts';
import { withProjectDB } from '../project/db/project_db.ts';
import { withProjectDeployment } from '../project/deployment/with_project_deployment.ts';
import { createCLICommandRunner, resolveRegisteredCommand } from './registered_commands.ts';
import { findProject, openProjectWorkspace } from './project_workspace.ts';

let root: string;
const WORKFLOWS = JSON.stringify(
  {
    workflows: {
      check: {
        title: 'Check',
        enabled: true,
        schedule: false,
        execute: { steps: [{ '@expr/literal': 1 }] },
      },
    },
  },
  null,
  2,
);

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'noemata-registered-commands-'));
  // No case here connects to ClickHouse. Port 1 has no listener, so a case
  // that starts to connect fails and cannot reach a ClickHouse on the
  // default port.
  await writeFile(
    join(root, 'noemata.json'),
    JSON.stringify({ db: { clickhouse: { binary: { http_port: 1 } } }, fs: { local: {} } }),
  );
  // A preview records the revision author from the project's account.
  await writeFile(join(root, '.env'), 'NOEMATA_USERNAME=tester\nNOEMATA_PASSWORD=secret\n');
  await mkdir(join(root, '@frames'));
  await writeFile(join(root, '@frames/alerts.workflows.json'), WORKFLOWS);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** Runs a registered command against the project in `root` and returns its exit code and output. */
async function run(...words: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const registered = resolveRegisteredCommand([...words, '--project', root], root);
  if (registered === null) {
    throw new Error(`${words.join(' ')} is not registered`);
  }
  let stdout = '';
  let stderr = '';
  const lifetime = new AbortController();
  const sink = (write: (text: string) => void) =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        write(chunk.toString());
        done();
      },
    });
  try {
    const code = await registered.run(
      {
        stdin: new PassThrough(),
        stdout: sink((text) => (stdout += text)),
        stderr: sink((text) => (stderr += text)),
      },
      lifetime.signal,
      SILENT_LOGGER,
    );
    return { code, stdout, stderr };
  } finally {
    lifetime.abort();
  }
}

it('registers enable, disable, and create for workflows, resources, and connectors', () => {
  const resolved = (words: string[]) => resolveRegisteredCommand(words, root) !== null;
  expect(
    Object.fromEntries(
      ['workflow', 'resource', 'connector'].flatMap((kind) =>
        ['enable', 'disable', 'create'].map((action) => [
          `${kind} ${action}`,
          resolved([kind, action, 'x#y']),
        ]),
      ),
    ),
  ).toEqual({
    'workflow enable': true,
    'workflow disable': true,
    'workflow create': true,
    'resource enable': true,
    'resource disable': true,
    'resource create': true,
    'connector enable': true,
    'connector disable': true,
    'connector create': true,
  });
  expect(resolved(['secret', 'create', 'x.secret.json'])).toBe(true);
});

it('registers publish, except for head recovery', () => {
  const resolved = (words: string[]) => resolveRegisteredCommand(words, root) !== null;
  expect({
    publish: resolved(['publish', '--dry-run']),
    restore: resolved(['publish', '--restore-head', 'r1']),
    assigned: resolved(['publish', '--restore-head=r1']),
    preview: resolved(['publish', 'preview']),
  }).toEqual({ publish: true, restore: false, assigned: false, preview: true });
});

it('writes the checkout file and reports the change', async () => {
  const disabled = await run('workflow', 'disable', '@frames/alerts.workflows.json#check');
  const text = await readFile(join(root, '@frames/alerts.workflows.json'), 'utf8');
  const again = await run('workflow', 'disable', '@frames/alerts.workflows.json#check');
  expect({ disabled, text, again }).toEqual({
    disabled: {
      code: 0,
      stdout:
        'Disabled "@frames/alerts.workflows.json#check" in "@frames/alerts.workflows.json". The change applies on publish.\n',
      stderr: '',
    },
    text: WORKFLOWS.replace('"enabled": true', '"enabled": false'),
    again: {
      code: 0,
      stdout: '"@frames/alerts.workflows.json#check" is already disabled.\n',
      stderr: '',
    },
  });
});

it('exits with 1 for an unknown ref', async () => {
  const { code, stderr } = await run('workflow', 'enable', '@frames/alerts.workflows.json#nightly');
  expect({ code, stderr }).toEqual({
    code: 1,
    stderr: 'No workflow "@frames/alerts.workflows.json#nightly" in the workspace.\n',
  });
});

/** Collects the events of one run. */
function collect(events$: ReturnType<CommandRunner['run']>): Promise<CommandRunEvent[]> {
  return new Promise((resolve, reject) => {
    const events: CommandRunEvent[] = [];
    events$.subscribe({
      next: (event) => events.push(event),
      error: reject,
      complete: () => resolve(events),
    });
  });
}

it('runs commands from a render on the checkout and refuses a revision selector', async () => {
  const lifetime = new AbortController();
  await using resources = new AsyncDisposableStack();
  let workspace: Promise<FrameWorkspace> | null = null;
  const host = {
    location: { cwd: root, projectDir: root },
    resources,
    workspace: () =>
      (workspace ??= openProjectWorkspace(
        { cwd: root, projectDir: root },
        { logger: SILENT_LOGGER, resources, signal: lifetime.signal },
      )),
    frameStore: async () => (await host.workspace()).store,
    project: () => findProject({ cwd: root, projectDir: root }),
    logger: SILENT_LOGGER,
  };
  const runner = createCLICommandRunner(host);
  try {
    const events = await collect(
      runner.run('workflow/disable', { ref: '@frames/alerts.workflows.json#check' }, 'json'),
    );
    await expect(
      collect(
        runner.run(
          'workflow/disable',
          {
            ref: '@frames/alerts.workflows.json#check',
            revision: { pinned: { id: 'missing' } },
          },
          'json',
        ),
      ),
    ).rejects.toThrow(
      'The CLI runs "workflow/disable" on the checkout and cannot select a deployment revision; omit `revision`.',
    );
    await expect(
      collect(runner.run('resource/list', { revision: { pinned: { id: 'missing' } } }, 'arrow')),
    ).rejects.toThrow(
      'The CLI runs "resource/list" on the checkout and cannot select a deployment revision; omit `revision`.',
    );
    const listed = (await collect(runner.run('resource/list', {}, 'arrow'))).at(-1);
    const text = await readFile(join(root, '@frames/alerts.workflows.json'), 'utf8');
    expect({
      listed: listed !== undefined && 'outcome' in listed && listed.outcome instanceof Table,
      last: events.at(-1),
      text,
    }).toEqual({
      listed: true,
      last: {
        outcome: {
          path: '@frames/alerts.workflows.json',
          pointer: '/workflows/check/enabled',
          changed: true,
          applies: 'on_publish',
        },
      },
      text: WORKFLOWS.replace('"enabled": true', '"enabled": false'),
    });
  } finally {
    lifetime.abort();
  }
});

/** Publishes an empty generation 0, so the deployment serves a revision for a preview to plan against. */
async function publishEmptyRevision(): Promise<void> {
  const project = await findProject({ cwd: root, projectDir: root });
  const { signal } = new AbortController();
  await withProjectDB({ project, logger: SILENT_LOGGER }, (db) =>
    withProjectDeployment({ db, reads: 'serving', signal }, async ({ history, username }) => {
      const plan = new DeploymentPlan({
        base: await history.snapshot(signal),
        content: [],
        author: { name: username, username },
        message: 'Initial',
        noemataVersion: null,
        schema: { schema_version: SERVED_SCHEMA_VERSIONS.newest },
      });
      await history.publish(plan, signal);
    }),
  );
}

it('previews the publication of the checkout and reports its object changes', async () => {
  await publishEmptyRevision();
  const { code, stdout } = await run('publish', 'preview', '--no-validate');
  expect({ code, stdout: stdout.trim().split('\n') }).toEqual({
    code: 0,
    stdout: [
      'added    workflow  @frames/alerts.workflows.json#check',
      'Preview contains 1 object change(s). Validation was skipped. Nothing was published.',
    ],
  });
});

it('reports the file changes of the checkout', async () => {
  await publishEmptyRevision();
  const { code, stdout } = await run('status');
  expect({ code, stdout: stdout.trim().split('\n') }).toEqual({
    code: 0,
    stdout: ['add    @frames/alerts.workflows.json', 'The draft changes 1 file(s).'],
  });
});
