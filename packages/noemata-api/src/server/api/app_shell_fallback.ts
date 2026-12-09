/** URL prefix for the SPA's frame routes (see {@link shouldServeAppShell}). */
const FRAMES_ROUTE_PREFIX = '/@frames';

/**
 * Returns the SPA's `index.html` for a client-routed URL. The asset server
 * that the entry point registered supplies the shell: Vite in development, and
 * the prebuilt `index.html` in production. The API server does not depend on
 * either. `sendPage` streams the shell with the page's bootstrap data, which is
 * why the shell is the only asset that the build does not pre-compress.
 */
export type AppShell = (url: string) => Promise<string>;

/**
 * Decide whether the catch-all should serve the SPA shell for `pathname`,
 * rather than letting the request fall through to Vite's static middleware
 * (and 404 if no such asset exists).
 *
 * Client routes under `/@frames/` may legitimately carry a file extension — a
 * Markdown document at `/@frames/docs/notes.md` is resolved and rendered by the
 * SPA — so they always get the shell. Without this, a deep link or refresh of
 * such a URL would 404 as a missing asset (its last segment has a dot) instead
 * of reaching the client router. Every other request whose last segment has a
 * dot is treated as a static asset (`.js`/`.wasm`/`.css`/…) and skipped.
 */
export function shouldServeAppShell(pathname: string): boolean {
  if (pathname === FRAMES_ROUTE_PREFIX || pathname.startsWith(`${FRAMES_ROUTE_PREFIX}/`)) {
    return true;
  }
  const lastSegment = pathname.split('/').at(-1) ?? '';
  return !lastSegment.includes('.');
}
