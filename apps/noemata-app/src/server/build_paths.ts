/**
 * Layout of the prebuilt server build, as POSIX path segments relative to the
 * app root. Single source of truth shared by the server build
 * (`build_server.ts`), the CLI publish bundler (`apps/noemata-cli/build_cli.ts`),
 * and the CLI's prod-server resolution (`services/noemata/start.ts`).
 *
 * Keep `package.json`'s `./server-bundle` export (`./.build/server/start.mjs`)
 * in sync with {@link SERVER_BUILD_BUNDLE} — exports cannot reference this const.
 */
export const SERVER_BUILD_DIR = '.build/server';

/**
 * The esbuild server entry (`node <bundle> --no-dev`). Self-contained apart from
 * `UNBUNDLABLE_PACKAGES`, but not self-contained as a *file*: the build splits,
 * so its lazily-loaded chunks sit beside it in {@link SERVER_BUILD_DIR} and the
 * whole directory has to travel together.
 */
export const SERVER_BUILD_BUNDLE = `${SERVER_BUILD_DIR}/start.mjs`;

/** The server bundle's esbuild metafile (used to derive published runtime deps). */
export const SERVER_BUILD_META = `${SERVER_BUILD_DIR}/meta.json`;
