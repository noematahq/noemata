import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emitWithTsc } from './tsc_emit.ts';

describe('emitWithTsc', () => {
  let packageDir: string;

  beforeEach(async () => {
    packageDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'noemata-tsc-emit-'));
    await fsp.mkdir(path.join(packageDir, 'src'));
    await fsp.writeFile(path.join(packageDir, 'package.json'), '{ "type": "module" }\n');
    await fsp.writeFile(path.join(packageDir, 'src', 'a.ts'), 'export const a = 1;\n');
    await fsp.writeFile(
      path.join(packageDir, 'src', 'index.ts'),
      "import { a } from './a.ts';\nexport const b = a + 1;\n",
    );
    await fsp.writeFile(
      path.join(packageDir, 'tsconfig.dist.json'),
      JSON.stringify({
        compilerOptions: {
          module: 'nodenext',
          moduleResolution: 'nodenext',
          target: 'es2022',
          strict: true,
          skipLibCheck: true,
          types: [],
          allowImportingTsExtensions: true,
          rewriteRelativeImportExtensions: true,
          declaration: true,
          sourceMap: true,
          rootDir: './src',
          outDir: './dist',
        },
        include: ['./src'],
      }),
    );
  });

  afterEach(async () => {
    await fsp.rm(packageDir, { recursive: true, force: true });
  });

  it('emits modules whose relative imports name the built .js files, with declarations', async () => {
    const outDir = path.join(packageDir, 'dist');
    emitWithTsc({ packageDir, outDir });

    expect(await fsp.readFile(path.join(outDir, 'index.js'), 'utf8')).toContain('from "./a.js"');
    expect(await fsp.readFile(path.join(outDir, 'index.d.ts'), 'utf8')).toContain(
      'declare const b',
    );
  }, 30_000);

  it('fails when tsc rejects the project', async () => {
    await fsp.writeFile(path.join(packageDir, 'src', 'a.ts'), 'export const a: number = "1";\n');
    expect(() => emitWithTsc({ packageDir, outDir: path.join(packageDir, 'dist') })).toThrow(
      'tsc failed',
    );
  }, 30_000);
});
