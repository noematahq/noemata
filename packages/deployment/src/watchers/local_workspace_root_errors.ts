/**
 * The `fs` modes that can keep the draft on the server's disk: `local`, and
 * `remote` with `disk: true`. The server reads the draft through the disk
 * layer and needs an accessible project directory.
 */
export type DiskWorkspaceMode = 'local' | 'remote';

const REMEDY: Record<DiskWorkspaceMode, string> = {
  local:
    'fs.local requires the server to run on the same host as the project. `noemata compose up` sets ' +
    'NOEMATA_PROJECT_DIR to the project directory, and a server started by hand serves its current directory.',
  remote:
    'fs.remote with disk: true uses the project directory as the draft, so the server has to run ' +
    'on the same host as the project. `noemata compose up` sets NOEMATA_PROJECT_DIR to the project directory.',
};

/**
 * Raised at server boot when the project directory the server runs for
 * (`resolveServerProjectDir`) is not an accessible directory on the server's
 * filesystem.
 *
 * The disk layer reads the *server's* disk. A missing project directory
 * almost always means that the server does not run on the same host as the
 * project, and a draft on disk requires that it does.
 */
export class LocalWorkspaceRootUnavailableError extends Error {
  readonly mode: DiskWorkspaceMode;
  readonly root: string;

  constructor(mode: DiskWorkspaceMode, root: string, options?: { cause?: unknown }) {
    super(
      `fs.${mode} cannot serve the project directory ${root}, because it is not an accessible directory. ${REMEDY[mode]}`,
      options,
    );
    this.name = 'LocalWorkspaceRootUnavailableError';
    this.mode = mode;
    this.root = root;
  }

  static is(error: unknown): error is LocalWorkspaceRootUnavailableError {
    return error instanceof LocalWorkspaceRootUnavailableError;
  }
}
