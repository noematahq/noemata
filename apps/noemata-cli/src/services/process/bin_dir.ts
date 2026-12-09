import os from 'node:os';
import path from 'node:path';

/**
 * User-wide directory where Noemata caches binaries it installs
 * (clickhouse, otelcol-contrib, …). Shared across all projects on the
 * machine — same convention as nvm/asdf/rustup.
 */
export const NOEMATA_BIN_DIR = path.join(os.homedir(), '.noemata', 'bin');
