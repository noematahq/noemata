import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { emitWithTsc } from '@noemata/dev-config/util/tsc_emit.ts';

/** Publish build: every `src/*.ts` module emitted to `dist/`, which `publishConfig.exports` points at. */
const packageDir = path.dirname(fileURLToPath(import.meta.url));
emitWithTsc({ packageDir, outDir: path.join(packageDir, 'dist') });
