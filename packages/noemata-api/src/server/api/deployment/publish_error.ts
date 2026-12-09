import {
  RequiredVersionBumpRefusedError,
  StaleDeploymentError,
} from '@noemata/cwd/deployment/errors';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  InternalError,
} from '@noemata/tinyschema/oats';
import {
  MissingResourceGrantsError,
  ResourceDeclarationsError,
  ResourceInstallLockLostError,
  ResourceInstallLockedError,
  ResourceObjectConflictError,
  TableAdoptionRequiredError,
  UnsupportedResourcesError,
  resourceStepFailures,
} from '@noemata/clickhouse/shared/db/resources/resource_install_errors.ts';
import { DraftConflictsError } from '@noemata/deployment/publication/preview_errors.ts';
import { mapWorkingDirectoryError } from '../working_directory/map_working_directory_error.ts';

/** The command that resumes resource installation for a served revision. */
const SERVED_INSTALLATION_REMEDY =
  'If the revision is already served, the draft has no changes left to publish. Run `noemata resource reinstall` to finish installing its resources.';

/** Maps publication, preview, and validation failures to API errors. */
export function publishErrorOf(error: unknown): unknown {
  if (
    StaleDeploymentError.is(error) ||
    ResourceInstallLockedError.is(error) ||
    ResourceObjectConflictError.is(error) ||
    DraftConflictsError.is(error)
  ) {
    return new ConflictError(error.message, { cause: error });
  }
  if (ResourceInstallLockLostError.is(error)) {
    return new ConflictError(`${error.message} ${SERVED_INSTALLATION_REMEDY}`, { cause: error });
  }
  if (MissingResourceGrantsError.is(error)) {
    return new ForbiddenError(
      `${error.message} Ask a ClickHouse administrator to grant them to "${error.user}", then publish again.`,
      { cause: error },
    );
  }
  if (
    ResourceDeclarationsError.is(error) ||
    UnsupportedResourcesError.is(error) ||
    TableAdoptionRequiredError.is(error) ||
    RequiredVersionBumpRefusedError.is(error)
  ) {
    return new BadRequestError(error.message, { cause: error });
  }
  const failures = resourceStepFailures(error);
  if (failures !== null) {
    return new InternalError(
      `${failures.map(({ message }) => message).join(' ')} Publish again to resume the installation. ${SERVED_INSTALLATION_REMEDY}`,
      { cause: error },
    );
  }
  return mapWorkingDirectoryError(error);
}
