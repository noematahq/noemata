/**
 * Build `.build/Noemata.app`: a universal (arm64 + x86_64) release build of the
 * Swift package, wrapped in an app bundle.
 *
 * The bundle is signed ad hoc unless `NOEMATA_TRAY_SIGNING_IDENTITY` names a
 * Developer ID Application identity. With `NOEMATA_TRAY_NOTARY_PROFILE` (a
 * `notarytool store-credentials` profile), the signed bundle is also notarized
 * and the ticket is stapled to it. `--release` requires macOS and both
 * variables, so a published package always contains a notarized app.
 */
import { execFile } from 'node:child_process';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const PACKAGE_DIR = import.meta.dirname;
const APP_DIR = path.join(PACKAGE_DIR, '.build', 'Noemata.app');
const EXECUTABLE = 'Noemata';
// The CLI's launchd label (`TRAY_LABEL` in apps/noemata-cli/src/tray/launch_agent.ts) uses the same identifier.
const BUNDLE_IDENTIFIER = 'sh.noemata.tray';
const MINIMUM_MACOS = '13.0';
const ARCHITECTURES = ['arm64', 'x86_64'];
const LOGO_DIR = path.resolve(PACKAGE_DIR, '..', 'noemata-app', 'src', 'browser', 'public');
const SIGNING_IDENTITY = process.env.NOEMATA_TRAY_SIGNING_IDENTITY ?? null;
const NOTARY_PROFILE = process.env.NOEMATA_TRAY_NOTARY_PROFILE ?? null;
const RELEASE = process.argv.includes('--release');

if (process.platform !== 'darwin') {
  if (RELEASE) {
    throw new Error(
      'A release build must run on macOS, because the package includes the tray app.',
    );
  }
  process.stdout.write('Not on macOS: skipped building the tray app.\n');
  process.exit(0);
}
if (RELEASE && (SIGNING_IDENTITY === null || NOTARY_PROFILE === null)) {
  throw new Error(
    'A release build requires NOEMATA_TRAY_SIGNING_IDENTITY and NOEMATA_TRAY_NOTARY_PROFILE. See "Signing and notarization" in apps/tray/README.md.',
  );
}
if (NOTARY_PROFILE !== null && SIGNING_IDENTITY === null) {
  throw new Error('NOEMATA_TRAY_NOTARY_PROFILE requires NOEMATA_TRAY_SIGNING_IDENTITY.');
}

const { version } = JSON.parse(
  await fsp.readFile(path.join(PACKAGE_DIR, 'package.json'), 'utf-8'),
) as { version: string };

// Each architecture has its own scratch directory, because SwiftPM writes every triple to the same product path.
const binaries = await Promise.all(
  ARCHITECTURES.map(async (arch) => {
    const args = [
      'build',
      '--configuration',
      'release',
      '--triple',
      `${arch}-apple-macosx${MINIMUM_MACOS}`,
      '--scratch-path',
      path.join(PACKAGE_DIR, '.build', `swift-${arch}`),
      '--package-path',
      PACKAGE_DIR,
    ];
    await run('swift', args);
    const { stdout } = await run('swift', [...args, '--show-bin-path']);
    return path.join(stdout.trim(), 'NoemataTray');
  }),
);

await fsp.rm(APP_DIR, { recursive: true, force: true });
const macOSDir = path.join(APP_DIR, 'Contents', 'MacOS');
await fsp.mkdir(macOSDir, { recursive: true });
await run('lipo', ['-create', '-output', path.join(macOSDir, EXECUTABLE), ...binaries]);
await renderIcons(path.join(APP_DIR, 'Contents', 'Resources'));
await fsp.writeFile(path.join(APP_DIR, 'Contents', 'Info.plist'), infoPlist(version));
if (SIGNING_IDENTITY === null) {
  await run('codesign', ['--force', '--sign', '-', '--options', 'runtime', APP_DIR]);
} else {
  // Notarization requires the hardened runtime and a secure timestamp.
  await run('codesign', [
    '--force',
    '--sign',
    SIGNING_IDENTITY,
    '--options',
    'runtime',
    '--timestamp',
    APP_DIR,
  ]);
  await run('codesign', ['--verify', '--strict', '--deep', APP_DIR]);
}
if (NOTARY_PROFILE !== null) {
  await notarize(NOTARY_PROFILE);
}

process.stdout.write(`Built ${APP_DIR}\n`);

/**
 * Submit the signed bundle to Apple's notary service, wait for the result, and
 * staple the ticket so Gatekeeper accepts the app without a network check.
 */
async function notarize(profile: string): Promise<void> {
  const archive = path.join(PACKAGE_DIR, '.build', 'Noemata.zip');
  await fsp.rm(archive, { force: true });
  await run('ditto', ['-c', '-k', '--keepParent', APP_DIR, archive]);
  try {
    const { stdout } = await run('xcrun', [
      'notarytool',
      'submit',
      archive,
      '--keychain-profile',
      profile,
      '--wait',
      '--output-format',
      'json',
    ]);
    const result = JSON.parse(stdout) as { id: string; status: string };
    if (result.status !== 'Accepted') {
      throw new Error(
        `Notarization finished with status ${result.status}. Run \`xcrun notarytool log ${result.id} --keychain-profile ${profile}\` for details.`,
      );
    }
  } finally {
    await fsp.rm(archive, { force: true });
  }
  await run('xcrun', ['stapler', 'staple', APP_DIR]);
  await run('xcrun', ['stapler', 'validate', APP_DIR]);
}

/**
 * Write the menu bar image (the black logo) and `AppIcon.icns` (the brand-color logo, which
 * the browser app's favicon also uses) into {@link resourcesDir}.
 */
async function renderIcons(resourcesDir: string): Promise<void> {
  const iconset = path.join(PACKAGE_DIR, '.build', 'AppIcon.iconset');
  await fsp.rm(iconset, { recursive: true, force: true });
  await run('swift', [
    path.join(PACKAGE_DIR, 'render_icons.swift'),
    path.join(LOGO_DIR, 'noemata-icon-black.svg'),
    path.join(LOGO_DIR, 'favicon.svg'),
    resourcesDir,
    iconset,
  ]);
  await run('iconutil', [
    '--convert',
    'icns',
    '--output',
    path.join(resourcesDir, 'AppIcon.icns'),
    iconset,
  ]);
}

function infoPlist(bundleVersion: string): string {
  const entries: Record<string, string | boolean> = {
    CFBundleIdentifier: BUNDLE_IDENTIFIER,
    CFBundleName: 'Noemata',
    CFBundleDisplayName: 'Noemata',
    CFBundleExecutable: EXECUTABLE,
    CFBundleIconFile: 'AppIcon',
    CFBundlePackageType: 'APPL',
    CFBundleShortVersionString: bundleVersion,
    CFBundleVersion: bundleVersion,
    LSMinimumSystemVersion: MINIMUM_MACOS,
    // A menu bar item without a Dock icon or app menu.
    LSUIElement: true,
  };
  const body = Object.entries(entries)
    .map(([key, value]) =>
      typeof value === 'boolean'
        ? `  <key>${key}</key>\n  <${value}/>`
        : `  <key>${key}</key>\n  <string>${value}</string>`,
    )
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
${body}
</dict>
</plist>
`;
}
