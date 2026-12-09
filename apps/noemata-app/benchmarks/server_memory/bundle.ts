import { mkdir, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { buildNodeBundle } from '@noemata/dev-config/util/esbuild_node_bundle.ts';
import { withChecksLock } from '@noemata/dev-cli/checks/checks_lock.mts';
import { packFiles } from '@noemata/frames/shared/testing/pack_files.ts';

await withChecksLock('server-memory preparation bundle', async () => {
  await mkdir('test-output/server-memory', { recursive: true });
  await buildNodeBundle({
    entryPoint: new URL('./prepare.ts', import.meta.url).pathname,
    outfile: resolve('apps/noemata-app/.build/memory-benchmark/prepare.mjs'),
  });
  await writeFile('test-output/server-memory/packs.json', JSON.stringify(packFiles()), {
    flag: 'wx',
  });
});
