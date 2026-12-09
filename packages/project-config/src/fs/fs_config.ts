import { ts } from '@noemata/tinyschema';

/**
 * The `fs` mode of the project, which sets where the deployment and the
 * drafts are stored.
 *
 * - `remote`: the deployment uses the file store in the database named by
 *   `deployment.name`. The draft is stored in the file store or, when `disk` is
 *   `true`, in the project directory.
 * - `local`: the server reads and writes the project directory through
 *   `HostWorkingDirectory`, without a file store in the database. The project
 *   directory contains the deployment and the draft, and nothing is written
 *   to ClickHouse. The server must run on the same host as the project.
 */
interface ProjectFSConfigRemote {
  remote: {
    /**
     * Whether the draft is the project directory on disk. When it is `false`,
     * the draft is the user's rows in the file store. `noemata compose up --edit` sets
     * it to `true` for one run. The default is `false`.
     */
    disk?: boolean;
  };
}

interface ProjectFSConfigLocal {
  local: {};
}

const projectFSConfigRemoteSchema = ts.exact<ProjectFSConfigRemote>()(
  ts.def(
    'ProjectFSConfigRemote',
    ts.robject({
      remote: ts.object({ disk: ts.boolean() }, { required: [], additionalProperties: false }),
    }),
  ),
);

const projectFSConfigLocalSchema = ts.exact<ProjectFSConfigLocal>()(
  ts.def(
    'ProjectFSConfigLocal',
    ts.robject({ local: ts.robject({}, { additionalProperties: false }) }),
  ),
);

export type ProjectFSConfig = ProjectFSConfigRemote | ProjectFSConfigLocal;

export const projectFSConfigSchema = ts.exact<ProjectFSConfig>()(
  ts.def(
    'ProjectFSConfig',
    ts.taggedUnion([projectFSConfigRemoteSchema, projectFSConfigLocalSchema]),
  ),
);
