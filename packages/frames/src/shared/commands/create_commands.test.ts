import { describe, expect, it } from 'vitest';
import type { CommandIO, CommandMode } from '@noemata/commands/command_io.ts';
import { createNonInteractiveCommandIO } from '@noemata/commands/non_interactive_command_io.ts';
import { CommandAbortedError } from '@noemata/commands/command_errors.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import { hashFileContents } from '@noemata/cwd/file_system';
import type { PackManifest } from '@noemata/frames-store/pack_manifest.ts';
import type { LayeredWorkingDirectory } from '@noemata/cwd/layered';
import { SILENT_COMMAND_OUTPUT } from '@noemata/commands/silent_command_output.ts';
import type { FrameStore } from '../store/frame_store.ts';
import { createFrameFixture, type FrameFixture } from '../testing/frame_fixture.ts';
import {
  createConnector,
  createResource,
  createSecret,
  createWorkflow,
  type CreateContext,
} from './create_commands.ts';

const EXECUTE = { threshold: { from: 'logs', value: 'count()' } };

const TEMPLATES = JSON.stringify(
  {
    templates: {
      workflows: {
        burst: {
          partial: {
            parameters: {
              type: 'object',
              description: 'Alerts on a burst of errors.',
              properties: {
                threshold: { type: 'number', default: 2 },
                service: { type: 'string' },
                level: { type: 'string', enum: ['warning', 'critical'], default: 'warning' },
              },
              required: ['service'],
            },
            template: { execute: EXECUTE },
          },
        },
        plain: { reference: { execute: EXECUTE } },
      },
      connectors: {
        post: {
          partial: {
            parameters: {
              type: 'object',
              properties: { credential: { type: 'string', format: 'secret' } },
              required: ['credential'],
            },
            configure: {
              form: {
                fields: [
                  { key: 'mode', title: 'Mode', select: { options: [{ value: 'bot' }] } },
                  { key: 'params.credential', title: 'Bot token', secret: {} },
                ],
              },
            },
            template: { execute: { '@expr/log': { message: 'post' } } },
          },
        },
      },
      resources: {
        namespace: {
          reference: {
            column: { table: 'sums', expression: "ResourceAttributes['service.namespace']" },
          },
        },
      },
    },
  },
  null,
  2,
);

const WORKFLOWS = JSON.stringify(
  {
    $schema: '../../.data/schemas/workflows.json',
    workflows: {
      check: { title: 'Check', enabled: true, schedule: { every: '1m' }, execute: EXECUTE },
    },
  },
  null,
  2,
);

function manifest(...files: string[]): string {
  const value: PackManifest = {
    integrationId: 'acme',
    version: '1.0.0',
    title: null,
    icon: null,
    files: files.map((path) => ({ path, sha256: hashFileContents({ string: '' }) })),
  };
  return JSON.stringify(value);
}

const FILES = {
  '@frames/mine/rules.templates.json': TEMPLATES,
  '@frames/mine/alerts.workflows.json': WORKFLOWS,
  '@frames/acme/.pack.json': manifest('alerts.workflows.json'),
  '@frames/acme/alerts.workflows.json': WORKFLOWS,
};

/** A terminal whose prompts answer from `answers` in order. */
function scriptedIO(answers: unknown[]): CommandIO & { asked: string[] } {
  const asked: string[] = [];
  const answer = <T>(message: string): Promise<T> => {
    asked.push(message);
    if (answers.length === 0) {
      throw new Error(`No scripted answer for "${message}".`);
    }
    return Promise.resolve(answers.shift() as T);
  };
  const mode: CommandMode = 'interactive';
  return {
    asked,
    mode,
    ...SILENT_COMMAND_OUTPUT,
    select: (prompt) => answer(prompt.message),
    confirm: (prompt) => answer(prompt.message),
    text: (prompt) => answer(prompt.message),
    secret: (prompt) => answer(prompt.message),
    number: (prompt) => answer(prompt.message),
    date: (prompt) => answer(prompt.message),
    duration: (prompt) => answer(prompt.message),
    multiselect: (prompt) => answer(prompt.message),
  };
}

function unattended(signal: AbortSignal): CommandIO {
  return createNonInteractiveCommandIO(SILENT_COMMAND_OUTPUT, signal);
}

/** Runs `command` on the fixture and reads the file its result names. */
async function run<O, R extends { path: string }>(
  fixture: FrameFixture,
  command: (
    store: FrameStore,
    directory: LayeredWorkingDirectory,
    context: CreateContext<O>,
  ) => Promise<R>,
  args: O,
  io?: CommandIO,
) {
  const { signal } = new AbortController();
  const result = await command(fixture.store(), fixture.directory, {
    args,
    io: io ?? unattended(signal),
    signal,
  });
  return { result, text: await fixture.read(result.path) };
}

/** The status code and message of each failed run, or the settled result for a run that did not fail. */
async function failures(runs: Promise<unknown>[]) {
  const attempts = await Promise.allSettled(runs);
  return attempts.map((attempt) =>
    attempt.status === 'rejected' && CommandFailedError.is(attempt.reason)
      ? [attempt.reason.statusCode, attempt.reason.message]
      : attempt,
  );
}

/** Each rejection as its status, message, and the option it names. */
async function optionFailures(runs: Promise<unknown>[]) {
  const attempts = await Promise.allSettled(runs);
  return attempts.map((attempt) =>
    attempt.status === 'rejected' && CommandFailedError.is(attempt.reason)
      ? [attempt.reason.statusCode, attempt.reason.message, attempt.reason.option]
      : attempt,
  );
}

describe('createEntry', () => {
  it('adds an entry to an existing file and keeps its formatting', async () => {
    const fixture = await createFrameFixture(FILES);
    const outcome = await run(fixture, createWorkflow, {
      path: '@frames/mine/alerts.workflows.json',
      name: 'bursts',
      template: './rules.templates.json#burst',
      params: { service: 'checkout', threshold: 5 },
      title: 'Checkout bursts',
      schedule: { every: '5m' },
    });
    const entry = {
      title: 'Checkout bursts',
      schedule: { every: '5m' },
      use: {
        ref: './rules.templates.json#/workflow/burst',
        params: { service: 'checkout', threshold: 5 },
      },
      enabled: true,
    };
    expect(outcome).toEqual({
      result: {
        path: '@frames/mine/alerts.workflows.json',
        name: 'bursts',
        pointer: '/workflows/bursts',
        entry,
        created_file: false,
        written: true,
        applies: 'on_publish',
      },
      text: JSON.stringify(
        {
          $schema: '../../.data/schemas/workflows.json',
          workflows: { ...JSON.parse(WORKFLOWS).workflows, bursts: entry },
        },
        null,
        2,
      ),
    });
  });

  it('creates the file with its schema, and applies now in a local directory', async () => {
    const fixture = await createFrameFixture(FILES);
    const ref = '@frames/mine/rules.templates.json#/connector/post';
    const params = { credential: { '@expr/secret': '@frames/mine/slack.secret.json' } };
    const outcome = await run(fixture, createConnector, {
      path: '@frames/mine/.local/team.connectors.json',
      name: 'slack',
      template: ref,
      params,
      enabled: false,
    });
    const entry = { use: { ref, params }, enabled: false };
    expect(outcome).toEqual({
      result: {
        path: '@frames/mine/.local/team.connectors.json',
        name: 'slack',
        pointer: '/connectors/slack',
        entry,
        created_file: true,
        written: true,
        applies: 'now',
      },
      text: `${JSON.stringify(
        { $schema: '../../../.data/schemas/connectors.json', connectors: { slack: entry } },
        null,
        2,
      )}\n`,
    });
  });

  it('writes a bare ref for a template without parameters, and resources apply on publish', async () => {
    const fixture = await createFrameFixture(FILES);
    const outcome = await run(fixture, createResource, {
      path: '@frames/mine/.local/index.resources.json',
      name: 'namespace',
      template: '@frames/mine/rules.templates.json#namespace',
      dry_run: true,
    });
    expect(outcome).toEqual({
      result: {
        path: '@frames/mine/.local/index.resources.json',
        name: 'namespace',
        pointer: '/resources/namespace',
        entry: { use: '@frames/mine/rules.templates.json#/resource/namespace', enabled: true },
        created_file: true,
        written: false,
        applies: 'on_publish',
      },
      text: null,
    });
  });

  it('asks for the template, name, parameters, title, and interval on a terminal', async () => {
    const fixture = await createFrameFixture(FILES);
    const io = scriptedIO([
      '@frames/mine/rules.templates.json#/workflow/burst',
      'bursts',
      2,
      'checkout',
      'critical',
      'Checkout bursts',
      '10m',
    ]);
    const outcome = await run(
      fixture,
      createWorkflow,
      { path: '@frames/mine/alerts.workflows.json' },
      io,
    );
    expect({ asked: io.asked, entry: outcome.result.entry }).toEqual({
      asked: [
        'Template for the workflow',
        'Name of the workflow',
        'threshold',
        'service',
        'level',
        'Title of the workflow',
        'Run every',
      ],
      entry: {
        title: 'Checkout bursts',
        schedule: { every: '10m' },
        use: {
          ref: '@frames/mine/rules.templates.json#/workflow/burst',
          params: { threshold: 2, service: 'checkout', level: 'critical' },
        },
        enabled: true,
      },
    });
  });

  it('asks only for the parameters the arguments omit', async () => {
    const fixture = await createFrameFixture(FILES);
    const io = scriptedIO(['payments']);
    const outcome = await run(
      fixture,
      createWorkflow,
      {
        path: '@frames/mine/alerts.workflows.json',
        name: 'bursts',
        template: './rules.templates.json#burst',
        params: { threshold: 3, level: 'warning' },
        title: 'Bursts',
        schedule: false,
      },
      io,
    );
    expect({ asked: io.asked, entry: outcome.result.entry }).toEqual({
      asked: ['service'],
      entry: {
        title: 'Bursts',
        schedule: false,
        use: {
          ref: './rules.templates.json#/workflow/burst',
          params: { threshold: 3, level: 'warning', service: 'payments' },
        },
        enabled: true,
      },
    });
  });

  it('names the flag to pass when an unattended run omits a required value', async () => {
    const fixture = await createFrameFixture(FILES);
    const path = '@frames/mine/alerts.workflows.json';
    const template = './rules.templates.json#burst';
    const attempts = await Promise.allSettled([
      run(fixture, createWorkflow, { path }),
      run(fixture, createWorkflow, { path, template }),
      run(fixture, createWorkflow, { path, template, name: 'bursts' }),
      run(fixture, createWorkflow, { path, template, name: 'bursts', params: { service: 'a' } }),
      run(fixture, createConnector, {
        path: '@frames/mine/team.connectors.json',
        template: '@frames/mine/rules.templates.json#post',
        name: 'slack',
      }),
    ]);
    expect(
      attempts.map((attempt) =>
        attempt.status === 'rejected' && CommandAbortedError.is(attempt.reason)
          ? attempt.reason.message
          : attempt,
      ),
    ).toEqual([
      'Pass --template <path>#<name> to choose a workflow template.',
      'Pass --name <name> to name the workflow.',
      `Pass --params '{"service": …}' to set the parameter.`,
      'Pass --title <text> to title the workflow.',
      `Pass --params '{"credential": …}' to set the parameter.`,
    ]);
  });

  it('refuses pack-managed files, other file kinds, missing templates, bad parameters, and existing names', async () => {
    const fixture = await createFrameFixture(FILES);
    const path = '@frames/mine/alerts.workflows.json';
    const template = '@frames/mine/rules.templates.json#burst';
    const titled = { name: 'x', template, title: 'Bursts', schedule: false as const };
    expect(
      await optionFailures([
        run(fixture, createWorkflow, {
          ...titled,
          path: '@frames/acme/alerts.workflows.json',
          params: { service: 'a' },
        }),
        run(fixture, createWorkflow, {
          path: '@frames/mine/index.frame.json',
          name: 'x',
          template,
        }),
        run(fixture, createWorkflow, {
          path,
          name: 'x',
          template: '@frames/mine/rules.templates.json#missing',
        }),
        run(fixture, createWorkflow, { ...titled, path, params: { service: 'a', other: 1 } }),
        run(fixture, createWorkflow, {
          ...titled,
          path,
          params: { service: 'a', threshold: 'high' },
        }),
        run(fixture, createWorkflow, { ...titled, path, name: 'check', params: { service: 'a' } }),
      ]),
    ).toEqual([
      [
        400,
        '"@frames/acme/alerts.workflows.json" is managed by the "acme" pack. Create the workflow in a file you own.',
        'path',
      ],
      [400, '"@frames/mine/index.frame.json" is not a `*.workflows.json` file.', 'path'],
      [400, 'No workflow template "@frames/mine/rules.templates.json#missing".', null],
      [400, 'Workflow template has no parameter "other".', 'params'],
      [
        400,
        'Parameter "threshold" does not match the template: Instance type "string" is invalid. Expected "number".',
        'params.threshold',
      ],
      [409, '"@frames/mine/alerts.workflows.json" already defines "check".', 'name'],
    ]);
  });

  it('finds an existing name past comments, and refuses a file that is not valid JSON', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/commented.workflows.json': `// Team alerts\n${WORKFLOWS}`,
      '@frames/mine/broken.workflows.json': '{ "workflows": {',
    });
    const created = {
      template: '@frames/mine/rules.templates.json#burst',
      params: { service: 'a' },
    };
    expect(
      await failures([
        run(fixture, createWorkflow, {
          ...created,
          path: '@frames/mine/commented.workflows.json',
          name: 'check',
        }),
        run(fixture, createWorkflow, {
          ...created,
          path: '@frames/mine/broken.workflows.json',
          name: 'x',
        }),
      ]),
    ).toEqual([
      [409, '"@frames/mine/commented.workflows.json" already defines "check".'],
      [
        400,
        '"@frames/mine/broken.workflows.json" is not valid JSON. Fix the file and run the command again.',
      ],
    ]);
  });

  it('writes a managed secret declaration with a generated revision, or an env declaration', async () => {
    const fixture = await createFrameFixture(FILES);
    const managed = await run(fixture, createSecret, {
      path: '@frames/mine/slack.secret.json',
      description: 'Slack bot token',
    });
    const env = await run(fixture, createSecret, {
      path: '@frames/mine/.local/github.secret.json',
      env: 'NOEMATA_SECRET_GITHUB',
    });
    const revision =
      'managed' in managed.result.declaration.source
        ? managed.result.declaration.source.managed.revision
        : null;
    expect({ managed, env, revision: revision?.replace(/^r-[0-9a-f-]{36}$/, 'r-<uuid>') }).toEqual({
      revision: 'r-<uuid>',
      managed: {
        result: {
          path: '@frames/mine/slack.secret.json',
          declaration: { description: 'Slack bot token', source: { managed: { revision } } },
          written: true,
        },
        text: `${JSON.stringify({ description: 'Slack bot token', source: { managed: { revision } } }, null, 2)}\n`,
      },
      env: {
        result: {
          path: '@frames/mine/.local/github.secret.json',
          declaration: { source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } },
          written: true,
        },
        text: `${JSON.stringify({ source: { env: { name: 'NOEMATA_SECRET_GITHUB' } } }, null, 2)}\n`,
      },
    });
  });

  it('asks for the secret source on a terminal, and refuses an existing declaration', async () => {
    const fixture = await createFrameFixture({
      ...FILES,
      '@frames/mine/old.secret.json': '{"source":{"env":{"name":"NOEMATA_SECRET_OLD"}}}',
    });
    const io = scriptedIO(['env', 'NOEMATA_SECRET_PAGER']);
    const asked = await run(
      fixture,
      createSecret,
      { path: '@frames/mine/pager.secret.json', dry_run: true },
      io,
    );
    const [existing, invalid] = await failures([
      run(fixture, createSecret, { path: '@frames/mine/old.secret.json' }),
      run(fixture, createSecret, { path: '@frames/mine/notes.md' }),
    ]);
    expect({
      asked: io.asked,
      declaration: asked.result.declaration,
      written: asked.result.written,
      text: asked.text,
      existing,
      invalid,
    }).toEqual({
      asked: ['Where the value lives', 'Environment variable (NOEMATA_SECRET_…)'],
      declaration: { source: { env: { name: 'NOEMATA_SECRET_PAGER' } } },
      written: false,
      text: null,
      existing: [409, '"@frames/mine/old.secret.json" already exists.'],
      invalid: [
        400,
        'Invalid secret path "@frames/mine/notes.md": expected a .secret.json file inside @frames.',
      ],
    });
  });
});
