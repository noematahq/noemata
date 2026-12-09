import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SERVER_BUILD_BUNDLE } from '@noemata/noemata-app/server/build_paths.ts';
import { LOG_FORMAT_ENV } from '@noemata/telemetry/server/config/resolve_server_telemetry_config.ts';
import { getProjectPaths } from '../../project/project_paths.ts';
import { IS_PUBLISHED_BUNDLE } from '../../published_bundle.ts';
import {
  assertManagedLocalApp,
  buildNoemataStart,
  buildProdServerEnv,
  isDevLaunchAvailable,
  resolveDevMonorepoRoot,
  resolveVendoredServerEntry,
} from './start.ts';

/** Where pnpm's virtual store puts the published bundle, relative to the consumer's root. */
const INSTALLED_BUNDLE = 'node_modules/.pnpm/noemata@0.0.1/node_modules/noemata/main.js';

/** Where the CLI's own source sits, relative to the monorepo root. */
const SOURCE_PATH = 'apps/noemata-cli/src/services/noemata/start.ts';

describe('resolveDevMonorepoRoot', () => {
  let root: string;

  beforeEach(async () => {
    root = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-dev-launch-'));
    await fsp.writeFile(
      path.join(root, 'package.json'),
      JSON.stringify({ name: 'noemata-monorepo' }),
    );
  });

  afterEach(async () => {
    await fsp.rm(root, { recursive: true, force: true });
  });

  it('resolves the root for source running inside the monorepo', () => {
    expect(resolveDevMonorepoRoot(path.join(root, SOURCE_PATH), false)).toBe(root);
  });

  it('rejects the published bundle even when a monorepo root is above it', () => {
    // The walk alone would succeed here — this is a `pnpm add noemata` inside
    // our own checkout, and only the build-time flag separates it from source.
    expect(resolveDevMonorepoRoot(path.join(root, INSTALLED_BUNDLE), true)).toBe(null);
    expect(resolveDevMonorepoRoot(path.join(root, INSTALLED_BUNDLE), false)).toBe(root);
  });

  it('rejects source that is not inside the monorepo', async () => {
    await fsp.writeFile(path.join(root, 'package.json'), JSON.stringify({ name: 'my-app' }));

    expect(resolveDevMonorepoRoot(path.join(root, SOURCE_PATH), false)).toBe(null);
  });
});

describe('isDevLaunchAvailable', () => {
  it('is available when running from monorepo source', () => {
    expect(IS_PUBLISHED_BUNDLE).toBe(false);
    expect(isDevLaunchAvailable()).toBe(true);
  });
});

describe('resolveVendoredServerEntry', () => {
  // The CLI bundle splits, so the module holding this logic is emitted into
  // `<pkg>/chunks/` — resolving from its own `import.meta.url` would look for
  // `<pkg>/chunks/vendor/...` and silently report "production build not found".
  // Anchoring to the CLI entry is what keeps it correct.
  it('resolves the vendored bundle beside the CLI entry, not beside its chunk', () => {
    expect(resolveVendoredServerEntry('/pkg/noemata/main.js')).toBe(
      path.join('/pkg/noemata/vendor/app', SERVER_BUILD_BUNDLE),
    );
  });
});

describe('assertManagedLocalApp', () => {
  // Both launch paths — `up`'s spawned child and `noemata server`'s in-process
  // host — gate on this, so a config neither can serve is rejected identically.
  it('accepts a local app', () => {
    expect(() => assertManagedLocalApp({ app: { local: { port: 3210 } } })).not.toThrow();
  });

  it('rejects a project with no app configured', () => {
    expect(() => assertManagedLocalApp({})).toThrow(/not configured/);
  });

  it('rejects an external app the CLI does not launch', () => {
    expect(() =>
      assertManagedLocalApp({ app: { external: { hosts: 'https://noemata.example' } } }),
    ).toThrow(/External/);
  });
});

describe('buildProdServerEnv', () => {
  it('pins the config layers and the compile cache to the project', () => {
    const project = {
      name: 'demo',
      dir: '/projects/demo',
      config: {},
      local: {},
      worktreeName: null,
    };

    expect(buildProdServerEnv(project, getProjectPaths(project))).toEqual({
      NOEMATA_PROJECT_DIR: '/projects/demo',
      NOEMATA_ROOT_DIR: '/projects/demo',
      // Under `.data/` so it is gitignored, and stable across restarts so the
      // second start reuses the code cache the first one wrote.
      NODE_COMPILE_CACHE: path.join('/projects/demo', '.data', 'compile-cache'),
    });
  });
});

describe('buildNoemataStart log format', () => {
  const project = {
    name: 'demo',
    dir: '/projects/demo',
    config: { app: { local: { port: 'auto' as const } } },
    local: {},
    worktreeName: null,
  };

  /** The format the spawned server is asked for, or undefined when unset. */
  function formatFor(logs: 'read' | 'discarded', isTTY: boolean): string | undefined {
    const original = process.stdout.isTTY;
    process.stdout.isTTY = isTTY;
    try {
      return buildNoemataStart(project, getProjectPaths(project), { dev: true, logs }).env?.[
        LOG_FORMAT_ENV
      ];
    } finally {
      process.stdout.isTTY = original;
    }
  }

  // The server's own stdout is a pipe on every launch path, so without this it
  // would default to `json` even under an interactive `noemata compose up`.
  it('asks for pretty when the output is read from a terminal', () => {
    expect(formatFor('read', true)).toBe('pretty');
  });

  it('leaves the format to the server when the terminal is not one', () => {
    expect(formatFor('read', false)).toBeUndefined();
  });

  // `noemata screenshot` spawns with `stdio: 'ignore'`. Asking for `pretty`
  // there starts a `pino-pretty` worker — a V8 isolate and a 4 MiB
  // SharedArrayBuffer — to render into a closed pipe.
  it('never asks for pretty when nothing reads the output', () => {
    expect(formatFor('discarded', true)).toBeUndefined();
    expect(formatFor('discarded', false)).toBeUndefined();
  });
});
