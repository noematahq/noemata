import { join } from 'node:path';

/** Native Pi history is owned by the Noemata conversation and deleted with it. */
export function piSessionFile(sessionDir: string): string {
  return join(sessionDir, 'pi-session.jsonl');
}
