import assert from 'node:assert/strict';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/** Adapt the archived replay harness, retaining its revision-specific correctness checks. */
/** @param {string} root */
export function adaptHarness(root) {
  const bench = join(root, 'bench');
  const registerPath = join(bench, 'register.mjs');
  let register = readFileSync(registerPath, 'utf8');
  const begin = register.indexOf("if(process.env.MAIN_CPU_PROFILE==='1')");
  const end = register.indexOf('const executions=', begin);
  assert(begin >= 0 && end > begin, 'Unsupported harness: profile lifecycle');
  register =
    register.slice(0, begin) +
    `
let diagnostics;
async function workerDiagnostics(action) {
 const lifetime = new AbortController();
 try {
  await Promise.all(globalThis.benchPools.map(async ({pool, kind}) => {
   if (pool.__benchNative) {
    await pool.run(action, {release:null, filename:'file://'+root+'/'+kind+'_worker.mjs',
      name:'__benchCollect', transferList:[], signal:lifetime.signal});
   } else {
    await pool.run(action, {release:null, filename:root+'/collect-worker.mjs', signal:lifetime.signal});
   }
  }));
 } finally { lifetime.abort(); }
}
globalThis.benchProfileStart = async () => {
 if (process.env.BENCH_DIAGNOSTICS !== '1') return;
 const { createDiagnostics } = await import('./diagnostics.mjs');
 diagnostics = createDiagnostics(dir, 'main');
 await diagnostics.start();
 await workerDiagnostics('start');
};
globalThis.benchProfileStop = async () => {
 if (diagnostics) await diagnostics.stop();
};
` +
    register.slice(end);
  const snapshotStart = register.indexOf('globalThis.snapshotMain=');
  const snapshotEnd = register.indexOf('\n', snapshotStart);
  assert(snapshotStart >= 0 && snapshotEnd > snapshotStart, 'Unsupported harness: main snapshot');
  register =
    register.slice(0, snapshotStart) +
    'globalThis.snapshotMain=async()=>{if(diagnostics)await diagnostics.retained("owners-live");};' +
    register.slice(snapshotEnd);
  assert(register.includes('globalThis.snapshotMain();'));
  register = register.replace('globalThis.snapshotMain();', 'await globalThis.snapshotMain();');
  const released = "globalThis.nativeCapture('released');";
  assert(register.includes(released), 'Unsupported harness: released checkpoint');
  register = register.replace(released, released + 'await globalThis.benchReleased();');
  register +=
    '\nglobalThis.benchReleased=async()=>{if(diagnostics)await diagnostics.retained("released");};\n';
  writeFileSync(registerPath, register);
  copyFileSync(new URL('./diagnostics.mjs', import.meta.url), join(bench, 'diagnostics.mjs'));
  // Each worker imports the same module URL from its bundle and collection task.
  writeFileSync(
    join(bench, 'profile-worker.mjs'),
    `
import { createDiagnostics } from './diagnostics.mjs';
import { workerData } from 'node:worker_threads';
export const diagnostics = process.env.BENCH_DIAGNOSTICS === '1'
 ? createDiagnostics(import.meta.dirname+'/runs/'+process.env.RUN_LABEL, workerData.kind) : null;
`,
  );
  writeFileSync(
    join(bench, 'collect-worker.mjs'),
    `
import * as v8 from 'node:v8';
import { diagnostics } from './profile-worker.mjs';
export default async function(action) {
 if (action === 'start') { await diagnostics.start(); return null; }
 if (diagnostics) { await diagnostics.stop(); await diagnostics.retained('owners-live'); }
 else { for(let i=0;i<3;i++){await new Promise(r=>setImmediate(r));global.gc();} }
 return {memory:process.memoryUsage(),heap:v8.getHeapStatistics(),spaces:v8.getHeapSpaceStatistics(),cpu:process.threadCpuUsage()};
}
`,
  );
  // Native dispatch must forward the diagnostic action to the task handler.
  const buildPath = join(bench, 'build.mjs');
  const build = readFileSync(buildPath, 'utf8');
  writeFileSync(
    buildPath,
    build.replace(
      '__benchCollect: async () => ({value:await benchCollect()',
      '__benchCollect: async (action) => ({value:await benchCollect(action)',
    ),
  );
}
