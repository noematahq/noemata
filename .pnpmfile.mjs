import { format } from 'node:util';

// pnpm loads this file before linking workspace packages, so imports must use relative paths.
// eslint-disable-next-line @noemata/eslint-plugin/no-relative-cross-package-imports -- see above
import {
  readWorkspaceReleaseVersions,
  withIntegrationRanges,
} from './packages/dev-config/src/util/integration_ranges.ts';
// eslint-disable-next-line @noemata/eslint-plugin/no-relative-cross-package-imports -- see above
import { writeProjectReferences } from './packages/workspace/src/bootstrap/build_project_references.ts';

function pnpmContextLogger(context) {
  const log = (msg) => context.log(msg);
  const noop = () => {};
  const self = {
    trace: noop,
    debug: noop,
    info: log,
    warn: log,
    error: log,
    fatal: log,
    child: () => self,
    isLogLevelEnabled: () => true,
  };
  return self;
}

const hooks = {
  async afterAllResolved(lockfile, context) {
    try {
      writeProjectReferences(lockfile, pnpmContextLogger(context));
    } catch (error) {
      context.log(format('writeProjectReferences failed', error));
    }

    return lockfile;
  },

  /** Publishes first-party integration packages with ranges computed from the workspace versions. */
  beforePacking(manifest) {
    return withIntegrationRanges(manifest, readWorkspaceReleaseVersions(import.meta.dirname));
  },
};

export { hooks };
