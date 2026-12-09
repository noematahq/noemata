import { describe, expect, it } from 'vitest';
import { isUnder, parseCommandProcesses } from './process_cleanup.ts';

const PLAYWRIGHT = /@playwright\/mcp|playwright-mcp/;
const STORYBOOK = /storybook/;

describe('parseCommandProcesses', () => {
  it('keeps only rows whose command matches a pattern', () => {
    const stdout = [
      '  100 node /repo/wt/foo/node_modules/@playwright/mcp/cli.js --headless',
      '  200 node /repo/wt/foo/node_modules/storybook/bin/index.cjs dev -p 6010',
      '  300 node /repo/wt/foo/node_modules/.bin/vite',
      'garbage line',
    ].join('\n');
    expect(parseCommandProcesses(stdout, [PLAYWRIGHT, STORYBOOK])).toEqual([
      { pid: 100, command: 'node /repo/wt/foo/node_modules/@playwright/mcp/cli.js --headless' },
      { pid: 200, command: 'node /repo/wt/foo/node_modules/storybook/bin/index.cjs dev -p 6010' },
    ]);
  });

  it('excludes this process and its parent', () => {
    const stdout = [
      `  ${process.pid} node @playwright/mcp/cli.js`,
      `  ${process.ppid} node storybook dev`,
      '  999 node @playwright/mcp/cli.js',
    ].join('\n');
    expect(parseCommandProcesses(stdout, [PLAYWRIGHT, STORYBOOK])).toEqual([
      { pid: 999, command: 'node @playwright/mcp/cli.js' },
    ]);
  });
});

describe('isUnder', () => {
  it('matches a directory and its descendants only', () => {
    expect(isUnder('/a/b', '/a/b')).toBe(true);
    expect(isUnder('/a/b/c', '/a/b')).toBe(true);
    expect(isUnder('/a/bc', '/a/b')).toBe(false);
    expect(isUnder('/a', '/a/b')).toBe(false);
  });
});
