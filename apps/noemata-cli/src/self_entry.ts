import { realpathSync } from 'node:fs';
import path from 'node:path';

/**
 * The absolute, symlink-resolved path of the CLI entrypoint that started this
 * process: the bundled `main.js` in a published install, or `src/main.ts`
 * when running from source.
 *
 * It is captured at module load, before `main.ts` rewrites `process.argv` to
 * drop the script path, and resolved to an absolute path, because the
 * original can be relative (e.g. `pnpm cli`). The `__supervise` child process
 * runs the CLI again through this path. A path computed relative to a
 * module's own location is wrong once modules are bundled into a layout that
 * differs from `src/`.
 *
 * `realpathSync` is needed because npm installs the bin as a symlink
 * (`node_modules/.bin/noemata -> ../noemata/main.js`), and `process.argv[1]`
 * is the path as invoked. Without it, code that derives a sibling path from
 * this value (the vendored server bundle, the integration assets) would look
 * inside `.bin/` and find nothing.
 */
export const SELF_ENTRY = realpathSync(path.resolve(process.argv[1]));
