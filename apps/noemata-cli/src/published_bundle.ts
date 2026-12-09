/**
 * The version `build_cli.ts` stamps into the published bundle (esbuild
 * `define`). It is undeclared when running from source, where `typeof` reports
 * `'undefined'` without throwing — which makes it the CLI's one signal of which
 * of the two shipped layouts it is running in.
 */
declare const __NOEMATA_CLI_VERSION__: string | undefined;

/** The embedded version, or `null` when running from the monorepo source tree. */
export const PUBLISHED_VERSION: string | null =
  typeof __NOEMATA_CLI_VERSION__ === 'undefined' ? null : __NOEMATA_CLI_VERSION__;

/** The git commit SHA `build_cli.ts` stamps into the published bundle. */
declare const __NOEMATA_BUILD_ID__: string | undefined;

/** The embedded build id (commit SHA), or `null` when running from the monorepo source tree. */
export const PUBLISHED_BUILD_ID: string | null =
  typeof __NOEMATA_BUILD_ID__ === 'undefined' ? null : __NOEMATA_BUILD_ID__;

/** The `@noemata/integration-sdk` version the bundle was built with; stamped beside the CLI version. */
declare const __NOEMATA_SDK_VERSION__: string | undefined;

/** The embedded SDK version, or `null` when running from the monorepo source tree. */
export const PUBLISHED_SDK_VERSION: string | null =
  typeof __NOEMATA_SDK_VERSION__ === 'undefined' ? null : __NOEMATA_SDK_VERSION__;

/**
 * Whether this CLI is the published bundle rather than the monorepo source
 * tree. Anything that only exists in the source tree — `pnpm dev`, the
 * integration pack sources — has to be gated on this.
 *
 * The same signal as {@link PUBLISHED_VERSION}, in the shape its callers ask
 * the question in: `build_cli.ts` stamps a version only into the bundle, so
 * carrying one *is* being the bundle.
 */
export const IS_PUBLISHED_BUNDLE: boolean = PUBLISHED_VERSION !== null;
