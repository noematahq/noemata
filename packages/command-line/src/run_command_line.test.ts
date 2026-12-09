import { PassThrough, Writable } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { ts } from '@noemata/tinyschema';
import type { CommandSpec } from '@noemata/commands/command.ts';
import { CommandFailedError } from '@noemata/commands/command_failed_error.ts';
import {
  CommandCancelledError,
  CommandInputError,
} from '@noemata/commands/command_input_errors.ts';
import { CommandRegistry } from '@noemata/commands/command_registry.ts';
import { createStreamCommandIO } from './stream_command_io.ts';

vi.mock('./stream_command_io.ts', { spy: true });
import { runCommandLine } from './run_command_line.ts';

const GREET_SPEC: CommandSpec<'greet', { name?: string; loud?: boolean }, { greeting: string }> = {
  name: 'greet',
  title: 'Greet',
  description: 'Greet someone.',
  help: () => 'Usage: noemata greet [name] [--loud]',
  cli: { positionals: ['name'], booleanFlags: { '--loud': 'loud' } },
  options: ts.object({ name: ts.string(), loud: ts.boolean() }, { additionalProperties: false }),
  json: ts.robject({ greeting: ts.string() }),
};

const SHOW_SPEC: CommandSpec<readonly ['config', 'show'], { fail?: boolean }, null> = {
  name: ['config', 'show'],
  title: 'Show config',
  description: 'Show the config.',
  help: () => 'Usage: noemata config show [--fail]',
  cli: { booleanFlags: { '--fail': 'fail' } },
  options: ts.object({ fail: ts.boolean() }, { additionalProperties: false }),
  json: ts.null(),
};

const USAGE = [
  'Usage: noemata <command>',
  '',
  'Commands:',
  '  greet        Greet someone.',
  '  config show  Show the config.',
  '',
  'Run `noemata <command> --help` for the help of a command.',
  '',
].join('\n');

function createRegistry() {
  return new CommandRegistry()
    .registerCommand(GREET_SPEC, async () => ({
      json: async ({ args, io }) => {
        const greeting = `Hello, ${args.name ?? 'world'}${args.loud ? '!' : '.'}`;
        io.log('info', greeting);
        return { greeting };
      },
    }))
    .registerCommand(SHOW_SPEC, async () => ({
      json: async ({ args }) => {
        if (args.fail) {
          throw new CommandFailedError('Cannot read the config.');
        }
        return null;
      },
    }));
}

/** Runs the command line and returns its exit code with the text written to each stream. */
async function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const output = { stdout: '', stderr: '' };
  const capture = (stream: 'stdout' | 'stderr') =>
    new Writable({
      write(chunk: Buffer, _encoding, done) {
        output[stream] += chunk.toString();
        done();
      },
    });
  const lifetime = new AbortController();
  try {
    const code = await runCommandLine(
      createRegistry(),
      {
        greet: () => ({ summary: 'Greeted.', exitCode: 0 }),
        'config/show': () => ({ summary: 'The config has 1 issue.', exitCode: 1 }),
      },
      args,
      { stdin: new PassThrough(), stdout: capture('stdout'), stderr: capture('stderr') },
      { signal: lifetime.signal, host: null },
    );
    return { code, ...output };
  } finally {
    lifetime.abort();
  }
}

describe('runCommandLine', () => {
  it('runs a command with its positionals and flags and prints the summary', async () => {
    expect(await run(['greet', 'Ada', '--loud'])).toEqual({
      code: 0,
      stdout: 'Hello, Ada!\nGreeted.\n',
      stderr: '',
    });
  });

  it.each([[[]], [['help']], [['--help']], [['-h']]])('prints the usage for %j', async (args) => {
    expect(await run(args)).toEqual({ code: 0, stdout: USAGE, stderr: '' });
  });

  it.each([
    [['--help', 'config', 'show']],
    [['config', '--help', 'show']],
    [['config', 'show', '--help']],
  ])('prints the help of a command for %j', async (args) => {
    expect(await run(args)).toEqual({
      code: 0,
      stdout: 'Usage: noemata config show [--fail]\n',
      stderr: '',
    });
  });

  it('passes help flags after the option terminator to the command', async () => {
    expect(await run(['greet', '--', '--help'])).toEqual({
      code: 0,
      stdout: 'Hello, --help.\nGreeted.\n',
      stderr: '',
    });
  });

  it('rejects an unknown command', async () => {
    expect(await run(['publish'])).toEqual({
      code: 1,
      stdout: '',
      stderr: `Unknown command: publish\n\n${USAGE}`,
    });
  });

  it.each([
    [['greet', '--json'], "Unknown option '--json'"],
    [['--json', 'greet'], "Unknown option '--json'"],
    [['greet', 'Ada', 'Lovelace'], 'Unexpected argument: Lovelace'],
  ])('rejects the arguments %j', async (args, message) => {
    expect(await run(args)).toEqual({
      code: 1,
      stdout: '',
      stderr: expect.stringContaining(message),
    });
  });

  it('exits with 1 for a failed outcome and for a command failure', async () => {
    expect(await run(['config', 'show'])).toEqual({
      code: 1,
      stdout: 'The config has 1 issue.\n',
      stderr: '',
    });
    expect(await run(['config', 'show', '--fail'])).toEqual({
      code: 1,
      stdout: '',
      stderr: 'Cannot read the config.\n',
    });
  });

  it.each([
    { error: new CommandCancelledError(), code: 130, message: 'Cancelled.' },
    {
      error: new CommandInputError('A value is required.'),
      code: 1,
      message: 'A value is required.',
    },
  ])('reports prompt error $message with exit code $code', async ({ error, code, message }) => {
    vi.mocked(createStreamCommandIO).mockImplementationOnce(() => {
      throw error;
    });
    expect(await run(['greet'])).toEqual({ code, stdout: '', stderr: `${message}\n` });
  });
});
