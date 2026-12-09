import { expect, it } from 'vitest';
import { takeHostFlags } from './host_flags.ts';

it.each([
  [['workflow', 'list'], { words: ['workflow', 'list'], projectDir: null, logFlags: [] }],
  [
    ['--project', 'p', 'workflow', 'list', '--debug'],
    { words: ['workflow', 'list'], projectDir: 'p', logFlags: ['--debug'] },
  ],
  [
    ['workflow', '--project=p', 'list'],
    { words: ['workflow', 'list'], projectDir: 'p', logFlags: [] },
  ],
  [['-p', 'p', 'workflow', 'list'], { words: ['workflow', 'list'], projectDir: 'p', logFlags: [] }],
  [
    ['connector', 'test', '--', '--project', 'p', '--trace'],
    {
      words: ['connector', 'test', '--', '--project', 'p', '--trace'],
      projectDir: null,
      logFlags: [],
    },
  ],
  [
    ['workflow', 'list', '--project'],
    { words: ['workflow', 'list'], error: '`--project` requires a project directory.' },
  ],
  [
    ['--project=', 'workflow', 'list'],
    { words: ['workflow', 'list'], error: '`--project` requires a project directory.' },
  ],
  [
    ['--project', 'a', 'workflow', 'list', '--project=b'],
    { words: ['workflow', 'list'], error: '`--project` can only be passed once.' },
  ],
])('takes the host flags from %j', (words, expected) => {
  expect(takeHostFlags(words)).toEqual(expected);
});
