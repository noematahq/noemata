import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

export interface TscEmitOptions {
  /** The package whose `tsconfig.dist.json` is compiled. */
  packageDir: string;
  /** Where the output lands, emptied first; passed as `--outDir`. */
  outDir: string;
}

/** Emits JavaScript, declarations, and source maps using the package's `tsconfig.dist.json`. */
export function emitWithTsc({ packageDir, outDir }: TscEmitOptions): void {
  rmSync(outDir, { recursive: true, force: true });
  const tscBin = createRequire(import.meta.url).resolve('typescript/bin/tsc');
  const result = spawnSync(
    process.execPath,
    [tscBin, '-p', path.join(packageDir, 'tsconfig.dist.json'), '--outDir', outDir],
    { cwd: packageDir, stdio: 'inherit' },
  );
  if (result.status !== 0) {
    throw new Error(`tsc failed for ${packageDir} (exit ${result.status})`, {
      cause: result.error,
    });
  }
}
