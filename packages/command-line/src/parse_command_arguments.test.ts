import { afterEach, expect, it, vi } from 'vitest';
import { CommandRequestError } from '@noemata/commands/command_errors.ts';
import type { CommandCLIArguments } from '@noemata/commands/command_cli_arguments.ts';
import { parseCommandArguments } from './parse_command_arguments.ts';

const ARGUMENTS: CommandCLIArguments = {
  positionals: ['source', 'destination'],
  booleanFlags: { '--force': 'overwrite', '-f': 'overwrite' },
  negatedFlags: { '--keep': 'overwrite' },
};

it.each([
  { words: [], expected: {} },
  { words: ['--force', 'one'], expected: { overwrite: true, source: 'one' } },
  { words: ['one', '-f', 'two'], expected: { overwrite: true, source: 'one', destination: 'two' } },
  { words: ['--force', '-f'], expected: { overwrite: true } },
  { words: ['--keep', 'one'], expected: { overwrite: false, source: 'one' } },
  { words: ['--force', '--keep'], expected: { overwrite: false } },
  { words: ['--', '--force', '-f'], expected: { source: '--force', destination: '-f' } },
  { words: ['one', '--', '--'], expected: { source: 'one', destination: '--' } },
])('maps declared arguments $words', ({ words, expected }) => {
  expect(parseCommandArguments(ARGUMENTS, words)).toEqual(expected);
});

it.each([['--unknown'], ['one', 'two', 'three'], ['--force=false']])(
  'rejects undeclared arguments %j',
  (...words) => {
    expect(() => parseCommandArguments(ARGUMENTS, words)).toThrow(CommandRequestError);
  },
);

it.each(['one', '--force'])('rejects arguments without declarations: %s', (word) => {
  expect(() => parseCommandArguments({}, [word])).toThrow(CommandRequestError);
});

it('accepts an empty argument list without declarations', () => {
  expect(parseCommandArguments({}, [])).toEqual({});
});

it('supports option keys that also exist on Object.prototype', () => {
  expect(
    parseCommandArguments({ positionals: ['__proto__'], booleanFlags: { '-c': 'constructor' } }, [
      'value',
      '-c',
    ]),
  ).toEqual(
    Object.fromEntries([
      ['__proto__', 'value'],
      ['constructor', true],
    ]),
  );
});

it.each([
  { words: ['--output', 'file'], expected: { output: 'file' } },
  { words: ['--output=file'], expected: { output: 'file' } },
  { words: ['--output=-file'], expected: { output: '-file' } },
  { words: ['--output='], expected: { output: '' } },
  { words: ['--output', 'one', '--output=two'], expected: { output: 'two' } },
  { words: ['--', '--output=file'], expected: { source: '--output=file' } },
])('maps declared value flags $words', ({ words, expected }) => {
  expect(
    parseCommandArguments({ valueFlags: { '--output': 'output' }, positionals: ['source'] }, words),
  ).toEqual(expected);
});

it.each([
  { words: ['--path', 'one'], expected: { paths: ['one'] } },
  {
    words: ['--path', 'one', '--path=two', '-p', 'three'],
    expected: { paths: ['one', 'two', 'three'] },
  },
  { words: ['--', '--path=one'], expected: { source: '--path=one' } },
])('collects repeated list flags $words', ({ words, expected }) => {
  expect(
    parseCommandArguments(
      { listFlags: { '--path': 'paths', '-p': 'paths' }, positionals: ['source'] },
      words,
    ),
  ).toEqual(expected);
});

it.each([
  { words: ['--param', 'a=1'], expected: { params: { a: '1' } } },
  {
    words: ['--param', 'a=1', '--param=b=x=y', '-P', 'a=2'],
    expected: { params: { a: '2', b: 'x=y' } },
  },
  { words: ['--', '--param=a=1'], expected: { source: '--param=a=1' } },
])('collects key=value pair flags $words', ({ words, expected }) => {
  expect(
    parseCommandArguments(
      { pairFlags: { '--param': 'params', '-P': 'params' }, positionals: ['source'] },
      words,
    ),
  ).toEqual(expected);
});

it.each([
  ['--param', 'novalue'],
  ['--param', '=1'],
])('rejects a pair flag without a key: %j', (...words) => {
  expect(() => parseCommandArguments({ pairFlags: { '--param': 'params' } }, words)).toThrow(
    /--param must be `key=value`/,
  );
});

it.each([
  { words: ['a'], expected: { first: 'a' } },
  { words: ['a', 'b', 'c'], expected: { first: 'a', others: ['b', 'c'] } },
  { words: ['a', '--', '--b'], expected: { first: 'a', others: ['--b'] } },
])('collects positionals beyond the declared ones into rest $words', ({ words, expected }) => {
  expect(parseCommandArguments({ positionals: ['first'], rest: 'others' }, words)).toEqual(
    expected,
  );
});

it('collects every positional into rest when none are declared', () => {
  expect(parseCommandArguments({ rest: 'targets' }, ['a', 'b'])).toEqual({ targets: ['a', 'b'] });
});

it.each([
  { words: ['--output'] },
  { words: ['--output', '--force'] },
  { words: ['--output', '--'] },
])('rejects missing flag values $words', ({ words }) => {
  expect(() => parseCommandArguments({ valueFlags: { '--output': 'output' } }, words)).toThrow(
    CommandRequestError,
  );
});

it('uses Node parsing for grouped short flags and attached string values', () => {
  expect(
    parseCommandArguments(
      {
        booleanFlags: { '-v': 'verbose', '-f': 'force' },
        valueFlags: { '-o': 'output', '--output': 'output' },
      },
      ['-vf', '--output=first', '-ofinal'],
    ),
  ).toEqual({ verbose: true, force: true, output: 'final' });
});

it('parses the text of a JSON flag and rejects text that is not JSON', () => {
  expect(
    parseCommandArguments(
      { jsonFlags: { '--params': 'params' }, valueFlags: { '--name': 'name' } },
      ['--params', '{"threshold": 2, "levels": ["a"]}', '--name=x'],
    ),
  ).toEqual({ params: { threshold: 2, levels: ['a'] }, name: 'x' });
  expect(() =>
    parseCommandArguments({ jsonFlags: { '--params': 'params' } }, ['--params', '{bad']),
  ).toThrow(/--params expects JSON/);
});

it('parses the value of a number flag and rejects text that is not a finite number', () => {
  expect(
    parseCommandArguments({ numberFlags: { '--start': 'start', '--end': 'end' } }, [
      '--start',
      '1767225600000',
      '--end=-1.5',
    ]),
  ).toEqual({ start: 1767225600000, end: -1.5 });
  for (const text of ['abc', '', ' ', 'Infinity', '12ms']) {
    expect(() =>
      parseCommandArguments({ numberFlags: { '--start': 'start' } }, [`--start=${text}`]),
    ).toThrow(new CommandRequestError(`--start expects a number: ${text}`));
  }
});

afterEach(() => {
  vi.useRealTimers();
});

it('resolves the value of a date flag to Unix milliseconds', () => {
  vi.useFakeTimers({ now: Date.parse('2026-10-26T12:00:00Z') });
  const flags = { dateFlags: { '--start': 'start' } } as const;
  expect(
    Object.fromEntries(
      ['1767225600000', '2026-10-26T10:30:00Z', '2026-10-26', 'now-1h', 'now-1d/d'].map((text) => [
        text,
        parseCommandArguments(flags, [`--start=${text}`]).start,
      ]),
    ),
  ).toEqual({
    '1767225600000': 1767225600000,
    '2026-10-26T10:30:00Z': Date.parse('2026-10-26T10:30:00Z'),
    '2026-10-26': Date.parse('2026-10-26T00:00:00Z'),
    'now-1h': Date.parse('2026-10-26T11:00:00Z'),
    'now-1d/d': Date.parse('2026-10-25T00:00:00Z'),
  });
});

it('rejects date flag text that is not a Unix timestamp, ISO 8601 date, or date math', () => {
  for (const text of ['yesterday', '', '-5', 'October 1', '2026-13-45']) {
    expect(() =>
      parseCommandArguments({ dateFlags: { '--start': 'start' } }, [`--start=${text}`]),
    ).toThrow(
      new CommandRequestError(
        `--start expects Unix milliseconds, an ISO 8601 date, or date math such as now-1h: ${text}`,
      ),
    );
  }
});

it('keeps the text of a duration flag and rejects text that is not a duration', () => {
  expect(
    parseCommandArguments({ durationFlags: { '--window': 'window' } }, ['--window', '24h']),
  ).toEqual({ window: '24h' });
  for (const text of ['soon', '0h', '1w', '24']) {
    expect(() =>
      parseCommandArguments({ durationFlags: { '--window': 'window' } }, [`--window=${text}`]),
    ).toThrow(new CommandRequestError(`--window expects a duration such as 30s or 24h: ${text}`));
  }
});

it('preserves the native parse error as the cause', () => {
  try {
    parseCommandArguments({ valueFlags: { '--output': 'output' } }, ['--output']);
    expect.unreachable('Expected a missing-value error');
  } catch (error) {
    expect(error).toMatchObject({
      name: 'CommandRequestError',
      cause: { code: 'ERR_PARSE_ARGS_INVALID_OPTION_VALUE' },
    });
  }
});
