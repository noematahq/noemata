import { fileURLToPath } from 'node:url';
import { withChecksLock } from './checks_lock.mts';

const rehearsal = fileURLToPath(
  new URL('../../noemata-cli/src/upgrade/testing/history_rehearsal.ts', import.meta.url),
);
const exitCode = await withChecksLock(
  'upgrade history rehearsal',
  (lease) =>
    new Promise<number>((resolve, reject) => {
      const child = lease.spawn(process.execPath, [rehearsal, ...process.argv.slice(2)], {
        stdio: 'inherit',
      });
      child.once('error', reject);
      child.once('close', (code) => resolve(code ?? 1));
    }),
);
process.exitCode = exitCode;
