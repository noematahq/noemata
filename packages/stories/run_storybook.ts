import { spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  STORYBOOK_BASE_PORT,
  getWorktreeName,
  getWorktreePortOffset,
} from '@noemata/workspace/worktree.ts';

/**
 * Launches Storybook on a per-worktree port: the base is offset by the same
 * amount as the API server (see `@noemata/workspace/worktree.ts`), so
 * parallel worktrees each get their own Storybook without manual config.
 */
const port = STORYBOOK_BASE_PORT + getWorktreePortOffset(getWorktreeName());

const configDir = resolve(dirname(fileURLToPath(import.meta.url)), '.storybook');

const child = spawn('storybook', ['dev', '-c', configDir, '-p', String(port)], {
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code) => process.exit(code ?? 0));
