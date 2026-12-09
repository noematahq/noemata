import {
  FileNotFoundError,
  PathOutsideWorkingDirectoryError,
  PathPatternError,
  StaleContentError,
  SymbolicLinkPathError,
  UnservedPathError,
} from '@noemata/cwd/file_system';
import {
  DeploymentNotInitializedError,
  DeploymentNameMismatchError,
  UnsupportedSchemaVersionError,
} from '@noemata/cwd/deployment/errors';
import { FileStoreNotInitializedError } from '@noemata/cwd/file_store';
import { CoordinationNotInitializedError } from '@noemata/std/coordination/coordination_errors.ts';
import {
  BadRequestError,
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ServiceUnavailableError,
} from '@noemata/tinyschema/oats';

/**
 * Translates working-directory file-system errors into the HTTP error
 * classes recognised by the API framework. Non-typed errors propagate
 * unchanged so they surface as 500s with their original cause.
 */
export function mapWorkingDirectoryError(error: unknown): Error {
  if (FileNotFoundError.is(error)) {
    return new NotFoundError(error.message, { cause: error });
  }
  if (StaleContentError.is(error)) {
    return new ConflictError(error.message, { cause: error });
  }
  if (PathOutsideWorkingDirectoryError.is(error)) {
    return new BadRequestError(error.message, { cause: error });
  }
  if (UnservedPathError.is(error) || SymbolicLinkPathError.is(error)) {
    return new ForbiddenError(error.message, { cause: error });
  }
  if (PathPatternError.is(error)) {
    return new BadRequestError(error.message, { cause: error });
  }
  if (
    DeploymentNotInitializedError.is(error) ||
    FileStoreNotInitializedError.is(error) ||
    CoordinationNotInitializedError.is(error) ||
    DeploymentNameMismatchError.is(error) ||
    UnsupportedSchemaVersionError.is(error)
  ) {
    return new ServiceUnavailableError(error.message, { cause: error });
  }
  return error instanceof Error ? error : new Error(String(error));
}
