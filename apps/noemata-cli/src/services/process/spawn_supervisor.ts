import { spawn } from 'node:child_process';
import { NOEMATA_AGENT_SESSION_ID_ENV } from '@noemata/noemata-api/api/agent/agent_activity.ts';
import { SELF_ENTRY } from '../../self_entry.ts';
import type { ServiceKind } from '../service_kind.ts';

/**
 * Spawn a detached supervisor child for {@link service} and return
 * immediately. The supervisor's lifetime is independent of this process:
 * it stays alive until `noemata compose stop` signals it.
 *
 * The child runs the current binary with `__supervise` as its argv —
 * same entrypoint, different mode. `dev` is forwarded so the supervisor
 * rebuilds the service in the same (dev vs. production) launch mode the
 * parent `up` was invoked with.
 *
 * The supervisor does not inherit `NOEMATA_AGENT_SESSION_ID`. It outlives the
 * agent turn that started it, and the commands it runs later are not part of
 * that turn.
 */
export function spawnSupervisor(service: ServiceKind, projectDir: string, dev: boolean): number {
  const { [NOEMATA_AGENT_SESSION_ID_ENV]: _agentSession, ...env } = process.env;
  const child = spawn(
    process.execPath,
    [SELF_ENTRY, '__supervise', service, '--project', projectDir, ...(dev ? ['--dev'] : [])],
    {
      detached: true,
      stdio: 'ignore',
      env,
    },
  );
  child.unref();
  if (!child.pid) {
    throw new Error(`Failed to spawn supervisor for ${service}`);
  }
  return child.pid;
}
