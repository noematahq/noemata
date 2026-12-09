import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { adaptHarness } from './adapt.mjs';

it('rejects incompatible harnesses before starting a cloud measurement', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-adapter-'));
  try {
    await mkdir(join(root, 'bench'));
    await writeFile(join(root, 'bench/register.mjs'), 'export const incompatible = true;');
    expect(() => adaptHarness(root)).toThrow('Unsupported harness: profile lifecycle');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('forwards diagnostic actions into native tasks and awaits main snapshots', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bench-adapter-'));
  try {
    await mkdir(join(root, 'bench'));
    await writeFile(
      join(root, 'bench/register.mjs'),
      `
if(process.env.MAIN_CPU_PROFILE==='1') oldProfile();
const executions={};
const patch="globalThis.snapshotMain();globalThis.nativeCapture('released');";
globalThis.snapshotMain=()=>{};
`,
    );
    await writeFile(
      join(root, 'bench/build.mjs'),
      '__benchCollect: async () => ({value:await benchCollect(),transferList:[]}),',
    );
    adaptHarness(root);
    const source = await readFile(join(root, 'bench/register.mjs'), 'utf8');
    expect(source).not.toContain('oldProfile');
    expect(source).toContain('await globalThis.snapshotMain();');
    expect(source).toContain('await globalThis.benchReleased();');
    expect(source).toContain("await workerDiagnostics('start')");
    expect(await readFile(join(root, 'bench/build.mjs'), 'utf8')).toContain(
      'await benchCollect(action)',
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
