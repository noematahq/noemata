import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDist } from './build_dist.ts';

/** Publish build: `pnpm run build` writes the package npm publishes to `dist/`. */
await buildDist(path.join(path.dirname(fileURLToPath(import.meta.url)), 'dist'));
