import * as clack from '@clack/prompts';
import { execa } from 'execa';
import { GracefulExitError } from '@noemata/std/graceful_exit_error.ts';
import type { ProjectAppConfig, ProjectAppTLS } from '@noemata/project-config/app/app_config.ts';
import type { ProjectConfig } from '@noemata/project-config/project_config.ts';
import { ensureMkcertCATrusted } from '../../../services/noemata/ensure_certificate.ts';
import { answerOrExit } from '../../../util/answer_or_exit.ts';
import { askUntilAnswered } from '../../../util/ask_until_answered.ts';
import { isToolAvailable } from '../../../util/tls.ts';
import { toolInstallHint } from '../../../util/tls_errors.ts';

type TLSTool = 'mkcert' | 'openssl';

/** The CLI tool each generation backend needs, and how to probe for it. */
const TLS_TOOL: Record<Exclude<ProjectAppTLS, 'none'>, { name: TLSTool; probe: string[] }> = {
  mkcert: { name: 'mkcert', probe: ['-CAROOT'] },
  'self-signed': { name: 'openssl', probe: ['version'] },
};

/** Homebrew formulae to install for each tool (mkcert needs NSS for Firefox/Chromium trust). */
const BREW_PACKAGES: Record<TLSTool, string[]> = {
  mkcert: ['mkcert', 'nss'],
  openssl: ['openssl'],
};

export async function runAppStep(
  existing?: ProjectConfig,
): Promise<ProjectConfig & { app: ProjectAppConfig }> {
  const current = existing?.app && 'local' in existing.app ? existing.app.local : undefined;
  const tls = await chooseTLS(current?.tls ?? defaultTLS());
  return { ...existing, app: { local: { port: current?.port ?? 'auto', tls } } };
}

/** Uses mkcert when it or Homebrew is available; otherwise uses self-signed TLS. */
function defaultTLS(): ProjectAppTLS {
  const { name, probe } = TLS_TOOL.mkcert;
  return isToolAvailable(name, probe) || isToolAvailable('brew', ['--version'])
    ? 'mkcert'
    : 'self-signed';
}

/**
 * Asks which HTTPS option to use. Asks again when the chosen option's tool is
 * missing and the user goes back to pick another option.
 */
function chooseTLS(initial: ProjectAppTLS): Promise<ProjectAppTLS> {
  return askUntilAnswered(async () => {
    const choice = answerOrExit(
      await clack.select<ProjectAppTLS>({
        message: 'Serve the local server over HTTPS?',
        initialValue: initial,
        options: [
          {
            value: 'mkcert',
            label: 'Yes — mkcert',
            hint: 'Locally trusted, no browser warning, HTTP/2',
          },
          {
            value: 'self-signed',
            label: 'Yes — self-signed',
            hint: 'Browser warning, HTTP/2',
          },
          { value: 'none', label: 'No — plain HTTP' },
        ],
      }),
    );

    if (choice === 'none') {
      return 'none';
    }

    const tool = TLS_TOOL[choice];
    return (await ensureToolInstalled(tool.name, tool.probe)) ? finishTLS(choice, initial) : null;
  });
}

/** Trusts the mkcert CA when selected, then returns the TLS backend. */
function finishTLS(choice: Exclude<ProjectAppTLS, 'none'>, initial: ProjectAppTLS): ProjectAppTLS {
  if (choice === 'mkcert') {
    ensureMkcertCATrusted();
    if (initial === 'self-signed') {
      clack.log.warn(
        'Switched from self-signed to mkcert. If your browser already accepted the old ' +
          'self-signed certificate, fully quit and reopen it so it picks up the new, ' +
          'trusted certificate.',
      );
    }
  }

  return choice;
}

/**
 * Returns `true` when `tool` is available. Offers Homebrew installation when
 * possible, or manual installation guidance and the option to choose another
 * TLS backend.
 */
async function ensureToolInstalled(tool: TLSTool, probe: string[]): Promise<boolean> {
  while (!isToolAvailable(tool, probe)) {
    const canBrew = isToolAvailable('brew', ['--version']);
    clack.note(
      canBrew
        ? `Noemata can install ${tool} for you with Homebrew, or install it manually:\n\n${toolInstallHint(tool)}`
        : toolInstallHint(tool),
      `${tool} is required for HTTPS and isn't installed`,
    );

    const action = answerOrExit(
      await clack.select<'install' | 'recheck' | 'back' | 'quit'>({
        message: 'How do you want to continue?',
        options: [
          ...(canBrew
            ? [{ value: 'install' as const, label: `Install ${tool} with Homebrew now` }]
            : []),
          { value: 'recheck', label: `I've installed ${tool}, check again` },
          { value: 'back', label: 'Pick another HTTPS option' },
          { value: 'quit', label: `Quit and install ${tool} myself` },
        ],
      }),
    );

    if (action === 'back') {
      return false;
    }
    if (action === 'quit') {
      // Non-zero: the project is no more configured than it was. Not the
      // cancelled code — this is an answered question, not a Ctrl-C.
      clack.outro(`Install ${tool}, then run this command again.`);
      throw new GracefulExitError(1);
    }
    if (action === 'install') {
      await installToolViaBrew(tool);
    }
    // 'install' falls through to re-check (so a failed install loops with the
    // note again); 'recheck' re-evaluates `isToolAvailable`.
  }
  return true;
}

/**
 * Install `tool` (plus its companion formulae) via Homebrew, surfacing progress
 * with a spinner. Non-fatal on failure — the caller's loop re-checks and
 * re-offers, so a transient `brew` error doesn't abort setup.
 */
async function installToolViaBrew(tool: TLSTool): Promise<void> {
  const spinner = clack.spinner();
  spinner.start(`Installing ${tool} with Homebrew…`);
  try {
    await execa('brew', ['install', ...BREW_PACKAGES[tool]], {
      env: { HOMEBREW_NO_AUTO_UPDATE: '1', HOMEBREW_NO_ANALYTICS: '1', NONINTERACTIVE: '1' },
    });
    spinner.stop(`Installed ${tool}.`);
  } catch (err) {
    spinner.stop(`Homebrew install of ${tool} failed.`);
    clack.log.error((err as Error).message);
  }
}
