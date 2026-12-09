import { expect, it } from 'vitest';
import { ts } from '@noemata/tinyschema';
import type { CommandDescriptor } from '@noemata/commands/command.ts';
import type { CommandName } from '@noemata/commands/command_name.ts';
import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { resolveCLICommand } from './resolve_cli_command.ts';

function spec(name: CommandName, cli: CommandCLIArguments): CommandDescriptor {
  return {
    name,
    title: 'Test',
    description: 'A test command.',
    help: () => '',
    cli,
    options: ts.object({}),
    json: ts.null(),
  };
}

const PROJECT = { valueFlags: { '--project': 'project' } } as const;
const INIT_LOCAL_SPEC = spec(['init', 'local'], PROJECT);
const specs = [
  spec('init', PROJECT),
  INIT_LOCAL_SPEC,
  spec(['init', 'remote'], PROJECT),
  spec(['config', 'show'], PROJECT),
  spec('ls', { positionals: ['directory'] }),
];

it.each([
  ['--project=project', 'config', 'show'],
  ['config', '--project=project', 'show'],
  ['config', 'show', '--project=project'],
  ['--project', 'project', 'config', 'show'],
  ['config', '--project', 'project', 'show'],
  ['config', 'show', '--project', 'project'],
])('resolves flags across command words: %j', (...words) => {
  const result = resolveCLICommand(specs, words);
  expect(result?.spec.name).toEqual(['config', 'show']);
  expect(result?.rest).toEqual(words.filter((word) => word !== 'config' && word !== 'show'));
});

it('does not interpret a flag value as a subcommand', () => {
  const result = resolveCLICommand(specs, ['init', '--project', 'local']);
  expect(result?.spec.name).toBe('init');
  expect(result?.rest).toEqual(['--project', 'local']);
});

it('selects the longest command and preserves repeated flags in order', () => {
  const result = resolveCLICommand(specs, [
    '--project=one',
    'init',
    '--project',
    'local',
    'remote',
    '--project=two',
  ]);
  expect(result?.spec.name).toEqual(['init', 'remote']);
  expect(result?.rest).toEqual(['--project=one', '--project', 'local', '--project=two']);
});

it('preserves positional arguments and stops command recognition at the separator', () => {
  expect(resolveCLICommand(specs, ['ls', '--', 'config'])?.rest).toEqual(['--', 'config']);
  expect(resolveCLICommand(specs, ['config', '--', 'show'])).toBeUndefined();
  expect(resolveCLICommand(specs, ['--', 'config', 'show'])).toBeUndefined();
  expect(resolveCLICommand(specs, ['project', 'config', 'show'])).toBeUndefined();
});

it('retains unknown flags so argument parsing can reject them', () => {
  expect(resolveCLICommand(specs, ['--unknown', 'config', 'show'])?.rest).toEqual(['--unknown']);
});

it('preserves boolean and help flags between command words', () => {
  const spec = { ...INIT_LOCAL_SPEC, cli: { booleanFlags: { '--verbose': 'verbose' } } };
  expect(resolveCLICommand([spec], ['--verbose', 'init', '--help', 'local'])?.rest).toEqual([
    '--verbose',
    '--help',
  ]);
});
