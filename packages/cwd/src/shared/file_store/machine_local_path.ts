import { createPathMatcher } from '../file_system/path_pattern.ts';
import { NOEMATA_DIR } from './file_store_consts.ts';

/**
 * Env files (`.env`, `.env.production`) hold machine-local secrets: the
 * deployment's encryption key and the operator's database credentials.
 */
const ENV_FILE_PATTERNS = ['**/.env', '**/.env.*'];

/**
 * The paths that hold one machine's state and secrets: the `.data` directory
 * and env files. The file store keeps contents in plaintext, so no layer
 * drafts, publishes, or serves one, and the disk routes of a local workspace
 * refuse them.
 */
export const MACHINE_LOCAL_FILE_PATTERNS = [NOEMATA_DIR, `${NOEMATA_DIR}/**`, ...ENV_FILE_PATTERNS];

const matchMachineLocalPath = createPathMatcher({ patterns: MACHINE_LOCAL_FILE_PATTERNS });

/**
 * Whether `path` is machine-local per {@link MACHINE_LOCAL_FILE_PATTERNS}.
 * Compared in lower case, so a case-insensitive disk cannot reach `.DATA` or
 * `.ENV` under another spelling.
 */
export function isMachineLocalPath(path: string): boolean {
  return matchMachineLocalPath(path.toLowerCase());
}
