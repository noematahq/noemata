# @noemata/tray

A macOS menu bar app for projects in `~/.noemata/registry.json`. It shows managed service states and lets you start, stop, or open projects. Starting a project stops other running projects first.

The app reads `~/.noemata/registry.json` and expands registered `noemata.projects.json` manifests. It reads each project's status in parallel with `noemata compose status --project <dir> --json`. Start and stop use that project's CLI to run `compose up --detach --no-open` and `compose stop`.

## Finding `noemata`

For each project, the app uses the nearest `node_modules/.bin/noemata` at or above its directory. In a Yarn Plug'n'Play project with `.pnp.cjs`, it runs `yarn noemata` from that directory. Otherwise, it looks for `noemata` on the shell's `PATH`.

Commands run in the user's interactive login shell (`$SHELL -ilc`), which loads startup files that configure `PATH` and Node.js version managers. The app removes startup output when both marker lines surround the command output. If either marker is missing, it uses all stdout. Status reads time out after 30 seconds. The menu retains the last status and displays read errors.

The source tree has no `noemata` bin. To run the app against it, define `noemata` in `~/.zshrc`:

```zsh
noemata() { node ~/dev/noemata/apps/noemata-cli/src/main.ts "$@" }
```

## Build and run

Requires macOS 13 or later and the Swift toolchain from Xcode or the Command Line Tools.

```bash
pnpm --filter @noemata/tray build:app
```

The script builds arm64 and x86_64 release binaries, combines them with `lipo`, and writes `.build/Noemata.app` with bundle identifier `sh.noemata.tray` and `LSUIElement`. It signs the bundle ad hoc unless a Developer ID identity is configured. `render_icons.swift` creates the menu bar image from `noemata-icon-black.svg` and the app icon from `favicon.svg` in `apps/noemata-app/src/browser/public/`.

```bash
open apps/tray/.build/Noemata.app
```

`open --env HOME=<dir>` runs it against another registry and uses that home directory's shell startup files.

## Signing and notarization

Publishing `noemata` runs `build:release`, which builds the app with `--release`. Release builds require macOS and both signing variables. `build_cli.ts --release` also requires Gatekeeper to accept the bundled app as notarized. `build:dist` and the pre-push build do not require signing or notarization credentials.

Set both variables before `pnpm release:publish` or `pnpm release:snapshot`, or to build a notarized app on its own:

```bash
NOEMATA_TRAY_SIGNING_IDENTITY="Developer ID Application: <name> (<team ID>)" \
NOEMATA_TRAY_NOTARY_PROFILE=noemata-notary \
pnpm --filter @noemata/tray build:app
```

- `NOEMATA_TRAY_SIGNING_IDENTITY` signs with that identity, the hardened runtime, and a secure timestamp. Without it, the bundle is signed ad hoc. `security find-identity -v -p codesigning` lists the identities.
- `NOEMATA_TRAY_NOTARY_PROFILE` names a profile saved with `xcrun notarytool store-credentials <profile> --apple-id <email> --team-id <team ID>`. The build submits the bundle with `notarytool submit --wait`, staples the ticket, and fails when Apple rejects it. Submissions usually finish within a few minutes; one took about 10 minutes.
- `--team-id` takes the 10-character team ID in parentheses in the identity name. A certificate fingerprint makes `store-credentials` fail with HTTP 500.
- `codesign` reports "unable to build chain to self-signed root" when the keychain lacks the Developer ID Certification Authority (G2) intermediate, or when the Developer ID certificate has a custom trust setting. Add the intermediate from https://www.apple.com/certificateauthority/ and set the certificate's trust to Use System Defaults.

`spctl --assess --type execute -vv .build/Noemata.app` prints `source=Notarized Developer ID` for a notarized build.

## Installing

`noemata tray install` copies the bundled app to `~/.noemata/Noemata.app` and loads the `sh.noemata.tray` login agent. The agent starts the app at login. On macOS, `noemata init` installs the app unless external edits are disabled. `build_cli.ts` copies `.build/Noemata.app` to `vendor/tray/Noemata.app` in the CLI package. On other platforms, `build:app` skips the build and the package omits the app.

## Refreshing

The app refreshes status when the menu opens, after each action, when a project's PID directory changes, and every five minutes. The five-minute poll also picks up registry edits and projects without a PID directory. A status read took about 2 seconds in the measured scratch-project run, mostly to start the shell and Node.js. If a refresh is requested during a read, the app runs another refresh afterward.

## Layout

- `Sources/NoemataTray/main.swift` starts the app.
- `Registry.swift` reads the registry and expands manifests into project directories.
- `ProjectCLI.swift` finds each project's `noemata` and runs it in the login shell.
- `MenuController.swift` owns the status item, builds the menu, and runs the start and stop commands.
- `StatusReport.swift` decodes the `compose status --json` output.
- `CommandRunner.swift` runs a command with an optional timeout and returns its exit code, stdout, and stderr.
- `build_app.ts` builds and signs the app bundle.
- `render_icons.swift` renders `MenuBarIcon.pdf` and the `AppIcon.iconset` sizes from the logo SVGs.
