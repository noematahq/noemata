import { spawn } from 'node:child_process';
import {
  WEBSITE_BASE_PORT,
  getWorktreeName,
  getWorktreePortOffset,
} from '@noemata/workspace/worktree.ts';

/**
 * Launches `astro dev`/`astro preview` on a per-worktree port: the base is
 * offset by the same amount as the API server and Storybook (see
 * `@noemata/workspace/worktree.ts`), so parallel worktrees each get their own
 * website server without manual config. A literal `--port` still overrides it.
 */
const command = process.argv[2];
if (command !== 'dev' && command !== 'preview') {
  throw new Error(`run_astro expects "dev" or "preview", got "${command ?? ''}".`);
}

const port = WEBSITE_BASE_PORT + getWorktreePortOffset(getWorktreeName());

const child = spawn('astro', [command, '--port', String(port)], {
  stdio: 'inherit',
  env: process.env,
});

child.on('exit', (code) => process.exit(code ?? 0));
