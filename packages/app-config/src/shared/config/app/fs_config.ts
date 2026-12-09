import { ts } from '@noemata/tinyschema';

/**
 * Store the deployment in ClickHouse. Store the draft in the ClickHouse file
 * store unless `disk` is `true`; in disk mode, use the project directory.
 *
 * With `disk: true`, the server reads draft files from the project directory
 * and watches for changes there. `noemata compose up --edit` enables this mode for one run.
 */
interface FSConfigRemote {
  remote: { disk?: boolean };
}

/**
 * Read and write the project directory through `HostWorkingDirectory`. This
 * offline mode has no database file store and requires the server to run on
 * the same host as the project directory.
 */
interface FSConfigLocal {
  local: {};
}

/**
 * Selects how the server reads and writes the working directory. Disk-backed
 * modes use the server's project directory; the config does not store a path.
 * Exactly one variant key is present, and its value holds that mode's options.
 *
 * @example
 * ```ts
 * const fs: FSConfig = { remote: {} };
 * const { type } = fromExternalVariant(fs); // 'remote'
 * ```
 */
export type FSConfig = FSConfigRemote | FSConfigLocal;

/**
 * Return whether `fs` stores the draft in the project directory.
 */
export function draftsOnDisk(fs: FSConfig): boolean {
  return !('remote' in fs) || fs.remote.disk === true;
}

const fsConfigRemoteSchema = ts.exact<FSConfigRemote>()(
  ts.robject({
    remote: ts.object({ disk: ts.boolean() }, { required: [] }),
  }),
);
const fsConfigLocalSchema = ts.exact<FSConfigLocal>()(ts.robject({ local: ts.robject({}) }));

export const fsConfigSchema = ts.exact<FSConfig>()(
  ts.oneOf([fsConfigRemoteSchema, fsConfigLocalSchema]),
);
