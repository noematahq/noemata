import { ProcessNotFoundError } from '../errors.ts';
import { pidAtPort } from './node_processes.ts';

/** Resolve a PID from a listening TCP port, throwing if not found. */
export async function findPidByPort(port: number): Promise<number> {
  const pid = await pidAtPort(port);
  if (pid === undefined) {
    throw new ProcessNotFoundError(`No process is listening on port ${port}.`);
  }
  return pid;
}
