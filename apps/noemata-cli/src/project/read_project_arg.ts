/**
 * Read `--project <dir>` / `--project=<dir>` / `-p <dir>` straight from argv.
 *
 * A raw scan rather than the parsed args because both callers run *before* the
 * `run` harness parses anything: they set `NOEMATA_PROJECT_DIR`, which the
 * harness reads while loading config.
 */
export function readProjectArg(argv: readonly string[]): string | null {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--project' || arg === '-p') {
      return argv[i + 1] ?? null;
    }
    if (arg.startsWith('--project=')) {
      return arg.slice('--project='.length);
    }
  }
  return null;
}
