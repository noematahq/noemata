import type { RunOptionsConfig } from '@noemata/app-bootstrap/types.ts';

/** Checks applied to the frame files an integration install wrote and their dependents. */
export type InstallChecks = 'none' | 'validate';

/**
 * `--validate` / `--no-validate` for the commands that install integrations
 * (`config`, `init`, and the `integration` subcommands). Static validation needs
 * no backend, so it defaults on. `noemata test` renders frames against the
 * live backend.
 */
export const VALIDATE_FLAG_OPTIONS = {
  validate: {
    type: 'boolean',
    default: true,
    description:
      'Statically validate the frames this install wrote (and everything that references them) before finishing. Needs no running backend. Use --no-validate to skip.',
  },
} satisfies RunOptionsConfig;

/** Resolve {@link InstallChecks} from parsed CLI flag values. */
export function resolveInstallChecks(values: { validate?: boolean }): InstallChecks {
  return values.validate === false ? 'none' : 'validate';
}
