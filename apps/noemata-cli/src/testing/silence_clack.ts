import { log } from '@clack/prompts';

/**
 * Vitest setup file: no-op the `@clack/prompts` `log.*` writers so the CLI's
 * user-facing chrome (`Frame packs: …`, `Initial sync: …`, `No Noemata project
 * …`) does not leak into test output. Production code calls these directly via
 * the shared clack singleton; the tests assert on return values and the file
 * store, never on logged lines, so silencing the writers loses no coverage.
 *
 * Only the `log.*` output methods are stubbed. Interactive prompts
 * (`confirm`/`select`/`text`/…) are left intact so a test that accidentally
 * drives an interactive path still fails loudly instead of silently hanging.
 */
const noop = (): void => {};
for (const key of Object.keys(log) as Array<keyof typeof log>) {
  log[key] = noop;
}
