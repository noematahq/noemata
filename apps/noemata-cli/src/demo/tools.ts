import { runPhase } from '../terminal/phase.ts';
import { ensureK3d, ensureKubectl } from './binaries.ts';

export interface DemoTools {
  readonly k3d: string;
  readonly kubectl: string;
}

/** Returns the k3d and kubectl paths, downloading either binary when missing. */
export async function ensureDemoTools(): Promise<DemoTools> {
  return runPhase(
    { live: Boolean(process.stdout.isTTY), title: 'Checking demo tools', done: 'Demo tools ready' },
    async () => {
      const [k3d, kubectl] = await Promise.all([ensureK3d(), ensureKubectl()]);
      return { k3d, kubectl };
    },
  );
}
