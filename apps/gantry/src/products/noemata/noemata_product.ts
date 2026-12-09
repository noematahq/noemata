import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execa } from 'execa';
import { ROOT_DIR } from '@noemata/workspace/constants.ts';
import { ProductReadinessError } from '../product_errors.ts';
import type { Product, ProductContext, ProductHandle, ProductStatus } from '../product.ts';
import { probe, waitForHttp } from '../wait_for.ts';
import { ensureFreshBuild } from './noemata_build.ts';
import {
  buildNoemataProject,
  buildNoemataProjectEnv,
  serializeNoemataProjectEnv,
  type NoemataProjectConfig,
} from './noemata_project.ts';

const NOEMATA_CLI = path.join(ROOT_DIR, 'apps', 'noemata-cli', 'src', 'main.ts');

/**
 * `noemata integration reinstall` flags that scope the install to this
 * ephemeral bench project. The install puts the `@opentelemetry` frame pack the
 * bench renders under `@frames/`.
 *
 * - `--no-external-edits` keeps every write inside the project directory, so
 *   the install can't touch the user's global `~/.claude/settings.json` or the
 *   repo-root Claude settings.
 * - `--no-skills` skips installing skill packs, which a bench never renders.
 * - `--no-validate` skips validating the installed frames, which `pnpm all`
 *   already covers.
 */
const REINSTALL_FLAGS = ['--no-external-edits', '--no-skills', '--no-validate'];

function noemataProjectDir(runtimeDir: string): string {
  return path.join(runtimeDir, 'project');
}

function readProject(runtimeDir: string): NoemataProjectConfig | null {
  const configFile = path.join(noemataProjectDir(runtimeDir), 'noemata.json');
  if (!existsSync(configFile)) {
    return null;
  }
  return JSON.parse(readFileSync(configFile, 'utf8')) as NoemataProjectConfig;
}

/** Write the project gantry stands up, returning its directory. */
function writeProject(ctx: ProductContext): string {
  const dir = noemataProjectDir(ctx.runtimeDir);
  mkdirSync(dir, { recursive: true });
  const project = buildNoemataProject({ ch: ctx.ch, port: ctx.port });
  writeFileSync(path.join(dir, 'noemata.json'), `${JSON.stringify(project, null, 2)}\n`);
  writeFileSync(
    path.join(dir, '.env'),
    serializeNoemataProjectEnv({
      ...buildNoemataProjectEnv(ctx.ch),
      // A fresh key per run: the bench project is discarded with its sessions.
      NOEMATA_ENCRYPTION_SERVER_KEY: randomBytes(32).toString('hex'),
    }),
    { mode: 0o600 },
  );
  return dir;
}

/** Bring up Noemata in prod (detached) via its own CLI, against the external CH. */
async function upNoemata(ctx: ProductContext): Promise<ProductHandle> {
  await ensureFreshBuild(ctx.log);
  const dir = writeProject(ctx);

  ctx.log('installing Noemata integrations…');
  try {
    await execa(
      'node',
      [NOEMATA_CLI, 'integration', 'reinstall', '--project', dir, ...REINSTALL_FLAGS],
      { cwd: ROOT_DIR, stdio: 'inherit' },
    );
  } catch (cause) {
    throw new ProductReadinessError({ product: 'noemata', detail: String(cause), cause });
  }

  ctx.log('starting Noemata (prod, detached)…');
  try {
    await execa(
      'node',
      [
        NOEMATA_CLI,
        'compose',
        'up',
        '--project',
        dir,
        '--prod',
        '--detach',
        '--yes',
        '--no-open',
        // ClickHouse is external and the project configures no collector.
        '--only',
        'server',
      ],
      { cwd: ROOT_DIR, stdio: 'inherit' },
    );
  } catch (cause) {
    throw new ProductReadinessError({ product: 'noemata', detail: String(cause), cause });
  }

  const origin = `https://localhost:${ctx.port}`;
  try {
    await waitForHttp(`${origin}/`, { timeoutMs: 60_000 });
  } catch (cause) {
    throw new ProductReadinessError({
      product: 'noemata',
      detail: `no response from ${origin}`,
      cause,
    });
  }
  return { product: 'noemata', origin };
}

async function downNoemata(runtimeDir: string): Promise<void> {
  await execa(
    'node',
    [NOEMATA_CLI, 'compose', 'stop', '--project', noemataProjectDir(runtimeDir)],
    {
      cwd: ROOT_DIR,
      reject: false,
    },
  );
}

async function statusNoemata(runtimeDir: string): Promise<ProductStatus> {
  const project = readProject(runtimeDir);
  if (!project) {
    return { running: false, detail: 'not provisioned' };
  }
  const origin = `https://localhost:${project.app.local.port}`;
  const status = await probe(`${origin}/`, 3000);
  return {
    running: status != null,
    detail: status != null ? `responding on ${origin}` : 'not responding',
  };
}

export const noemataProduct: Product = {
  up: upNoemata,
  down: downNoemata,
  // The browser proxies every ClickHouse query through the server's `/_proxy`.
  queryPathRegex: '/_proxy',
  status: statusNoemata,
  preferredPort: 3000,
};
