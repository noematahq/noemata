import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LocalCoordinator } from '../local_coordinator.ts';

/** A {@link LocalCoordinator} over a fresh directory under the OS temporary directory, for tests. */
export function temporaryLocalCoordinator(): LocalCoordinator {
  return new LocalCoordinator({ directory: mkdtempSync(join(tmpdir(), 'noemata-coordination-')) });
}
