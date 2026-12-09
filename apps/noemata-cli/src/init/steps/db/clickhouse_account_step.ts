import crypto from 'node:crypto';
import os from 'node:os';
import * as clack from '@clack/prompts';
import {
  INSTANCE_IDENTITY_USERNAME_ENV,
  INSTANCE_IDENTITY_PASSWORD_ENV,
} from '@noemata/app-config/load/instance_identity_env.ts';
import type { BasicAuth } from '@noemata/specs/model/auth/auth.ts';
import type { ProjectClickHouseConfig } from '@noemata/project-config/db/db_clickhouse_config.ts';
import { readEnvFile } from '@noemata/deployment/env/env_file.ts';
import { withInterruptSignal } from '../../../util/with_interrupt_signal.ts';
import { NOEMATA_PASSWORD, NOEMATA_USERNAME } from '../../../project/current_user.ts';
import { checkClickHouseAccount } from '../../../project/db/check_clickhouse_account.ts';
import { isManagedClickHouse } from '../../../project/db/derive_clickhouse_db.ts';
import { deriveClickHouseHosts } from '../../../project/db/derive_clickhouse_hosts.ts';
import { accountEnv, DEFAULT_CLICKHOUSE_ACCOUNT } from '../../env/account_credentials.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { promptText } from '../../../util/prompt_text.ts';

/** Whether the selected account is ClickHouse's `default` user or a password-based account. */
type AccountKind = 'default' | 'password';

/**
 * Asks for the current user's ClickHouse account and returns its `.env` keys.
 * Seeds an absent external instance identity and preserves configured instance-identity fields.
 * Managed ClickHouse uses the selected password for its single default account.
 *
 * - A managed ClickHouse has one user, `default`. The step asks whether it
 *   gets a password.
 * - An external ClickHouse takes a username and password, which the step
 *   checks against ClickHouse. The `default` user without a password is also
 *   offered, unless `requireUsername` is set.
 */
export async function runClickHouseAccountStep(
  envFile: string,
  db: ProjectClickHouseConfig,
  options: {
    requireUsername: boolean;
    /** The worktree port offset of the project, which a managed ClickHouse adds. */
    portOffset: number;
  },
): Promise<Record<string, string>> {
  const existing = await readEnvFile(envFile);
  const preparedAccount = (account: BasicAuth): Record<string, string> => {
    const hasInstanceIdentity = [
      INSTANCE_IDENTITY_USERNAME_ENV,
      INSTANCE_IDENTITY_PASSWORD_ENV,
    ].some((key) => (process.env[key] ?? existing[key]) !== undefined);
    return hasInstanceIdentity
      ? { [NOEMATA_USERNAME]: account.username, [NOEMATA_PASSWORD]: account.password }
      : accountEnv(account);
  };
  const previous: AccountKind =
    existing[NOEMATA_PASSWORD] ||
    (existing[NOEMATA_USERNAME] ?? DEFAULT_CLICKHOUSE_ACCOUNT.username) !==
      DEFAULT_CLICKHOUSE_ACCOUNT.username
      ? 'password'
      : 'default';

  if (isManagedClickHouse(db)) {
    const kind = await promptAccountKind(previous, {
      default: 'No password — local development only',
      password: `A password for the \`${DEFAULT_CLICKHOUSE_ACCOUNT.username}\` user, written to .env`,
    });
    return accountEnv(
      kind === 'default'
        ? DEFAULT_CLICKHOUSE_ACCOUNT
        : {
            username: DEFAULT_CLICKHOUSE_ACCOUNT.username,
            password: await promptManagedPassword(existing[NOEMATA_PASSWORD]),
          },
    );
  }

  if (options.requireUsername) {
    clack.log.info(
      'The shared file store records drafts and publications under your ClickHouse username.',
    );
  }
  const kind = options.requireUsername
    ? 'password'
    : await promptAccountKind(previous, {
        default: `The \`${DEFAULT_CLICKHOUSE_ACCOUNT.username}\` user without a password`,
        password: 'Written to .env',
      });
  return preparedAccount(
    kind === 'default'
      ? DEFAULT_CLICKHOUSE_ACCOUNT
      : await promptExternalAccount(db, options.portOffset, existing[NOEMATA_USERNAME]?.trim()),
  );
}

async function promptAccountKind(
  initial: AccountKind,
  hints: Record<AccountKind, string>,
): Promise<AccountKind> {
  return answerOrExit(
    await clack.select({
      message: 'Which ClickHouse account does this project use?',
      options: [
        { value: 'default' as const, label: 'Default user', hint: hints.default },
        { value: 'password' as const, label: 'Username and password', hint: hints.password },
      ],
      initialValue: initial,
    }),
  );
}

/** Returns a generated, existing, or manually entered password for managed ClickHouse. */
async function promptManagedPassword(existingPassword: string | undefined): Promise<string> {
  const mode = answerOrExit(
    await clack.select({
      message: 'ClickHouse password (written to .env)',
      options: [
        {
          value: 'generate' as const,
          label: 'Generate a random password',
          hint: '32 hex chars; written to .env',
        },
        ...(existingPassword
          ? [
              {
                value: 'keep' as const,
                label: 'Keep existing password',
                hint: 'Leave .env value unchanged',
              },
            ]
          : []),
        { value: 'enter' as const, label: 'Enter manually' },
      ],
      initialValue: existingPassword ? ('keep' as const) : ('generate' as const),
    }),
  );
  switch (mode) {
    case 'generate':
      return crypto.randomBytes(16).toString('hex');
    case 'keep':
      return existingPassword!;
    case 'enter':
      return answerOrExit(
        await clack.password({
          message: 'Password',
          validate: (value) => (!value ? 'Password cannot be empty' : undefined),
        }),
      );
  }
}

/**
 * Prompts for credentials on an external ClickHouse and checks them. Repeats
 * the prompt after rejection. Keeps the credentials when ClickHouse is
 * unreachable.
 */
async function promptExternalAccount(
  db: ProjectClickHouseConfig,
  portOffset: number,
  existingUsername: string | undefined,
): Promise<BasicAuth> {
  const hosts = deriveClickHouseHosts(db, portOffset);
  let initialUsername = existingUsername || os.userInfo().username;
  for (;;) {
    const username = await promptText('ClickHouse username', initialUsername);
    // A ClickHouse user can have an empty password.
    const password = answerOrExit(await clack.password({ message: 'ClickHouse password' })) ?? '';
    const check = await withInterruptSignal((signal) =>
      checkClickHouseAccount(db, portOffset, { username, password }, signal),
    );
    if ('rejected' in check) {
      clack.log.error(
        `ClickHouse at ${hosts} rejected these credentials: ${check.rejected.message}`,
      );
      initialUsername = username;
      continue;
    }
    if ('unreachable' in check) {
      clack.log.warn(
        `ClickHouse at ${hosts} could not check these credentials (${check.unreachable.reason}). The wizard will save them without validation.`,
      );
    }
    return { username, password };
  }
}
