import { PassThrough, Writable } from 'node:stream';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ts } from '@noemata/tinyschema';
import type { CommandSpec } from '@noemata/commands/command.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import { registerCommandGroup, reportCommandGroup } from './command_group.ts';
import { runCommandLine } from './run_command_line.ts';

const LIST_SPEC: CommandSpec<readonly ['workflow', 'list'], Record<string, never>, null> = {
  name: ['workflow', 'list'],
  title: 'List workflows',
  description: 'List the workflows.',
  help: () => 'Usage: noemata workflow list',
  options: ts.object({}, { additionalProperties: false }),
  json: ts.null(),
};

const GROUP_USAGE = [
  'Usage: noemata workflow <command>',
  '',
  'Commands:',
  '  workflow list  List the workflows.',
  '',
  'Run `noemata workflow <command> --help` for the help of a command.',
].join('\n');

let lifetime: AbortController;
beforeEach(() => {
  lifetime = new AbortController();
});
afterEach(() => lifetime.abort());

async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const registry = registerCommandGroup(
    new CommandRegistry().registerCommand(LIST_SPEC, async () => ({ json: async () => null })),
    { name: 'workflow', title: 'Workflows', description: 'Manage workflows.' },
  );
  const output = { stdout: '', stderr: '' };
  const capture = (stream: 'stdout' | 'stderr') =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        output[stream] += chunk.toString();
        done();
      },
    });
  const code = await runCommandLine(
    registry,
    {
      'workflow/list': () => ({ summary: 'Found 0 workflows.', exitCode: 0 }),
      workflow: reportCommandGroup,
    },
    args,
    { stdin: new PassThrough(), stdout: capture('stdout'), stderr: capture('stderr') },
    { signal: lifetime.signal, host: null },
  );
  return { code, ...output };
}

it('runs a command of the group', async () => {
  expect(await run(['workflow', 'list'])).toEqual({
    code: 0,
    stdout: 'Found 0 workflows.\n',
    stderr: '',
  });
});

it('prints the commands of the group for --help, and fails with them without a command', async () => {
  expect({
    help: await run(['workflow', '--help']),
    bare: await run(['workflow']),
    unknown: await run(['workflow', 'remove']),
  }).toEqual({
    help: { code: 0, stdout: `${GROUP_USAGE}\n`, stderr: '' },
    bare: { code: 1, stdout: '', stderr: `${GROUP_USAGE}\n` },
    unknown: {
      code: 1,
      stdout: '',
      stderr: `Unknown workflow command: remove\n\n${GROUP_USAGE}\n`,
    },
  });
});
