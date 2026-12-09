import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import FastifyVite from '@fastify/vite';
import type { ViteDevServer } from 'vite';
import type { AssetServer } from './asset_server.ts';

/**
 * Serves the client through Vite, with HMR. Development only — this module is
 * why `@fastify/vite` (and the Vite/Rolldown/LightningCSS/esbuild tree behind
 * it) must never be reachable from the production entry point, which is bundled
 * for distribution.
 */
export function createViteAssetServer(appRoot: string): AssetServer {
  let devServer: ViteDevServer | null = null;
  return {
    // The shell is read and transformed on every request, as `@fastify/vite`
    // does, so the next load includes an edit to `index.html`.
    appShell: async (url) => {
      if (devServer === null) {
        throw new Error('The Vite dev server has not started');
      }
      const shell = await readFile(join(devServer.config.root, 'index.html'), 'utf8');
      return devServer.transformIndexHtml(url, shell);
    },
    async register(root) {
      await root.register(FastifyVite, {
        root: appRoot,
        // Relative on purpose: @fastify/vite 9.0.2 mislocates `vite.config.json`
        // for an absolute `distDir` (it applies `dirname()` to it); a relative
        // path routes through `findViteConfigJson` and resolves correctly.
        distDir: '.build',
        dev: true,
        spa: true,
      });
      await root.vite.ready();
      devServer = root.vite.devServer ?? null;
    },
  };
}
