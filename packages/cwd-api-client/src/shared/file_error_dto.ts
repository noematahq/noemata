import {
  FileDeletedError,
  FileNotFoundError,
  PathOutsideWorkingDirectoryError,
  StaleContentError,
} from '@noemata/cwd/file_system';
import type {
  FileErrorDTO,
  FileErrorDetailsDTO,
} from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import { describeError, ensureError } from '@noemata/std/error.ts';

/**
 * Converts the file-system errors of layer reads and mutations to their
 * working-directory DTOs and back. This module is the only place that does
 * the conversion.
 *
 * Consumers branch on the error classes. `FrameStore` treats a
 * `FileNotFoundError` as an absent frame, and the editor starts its conflict
 * flow on a `StaleContentError`. An error sent over HTTP therefore has to be
 * decoded to the same class, with the same fields.
 */

/** Detail beyond the message, for the errors that carry any. */
function encodeFileErrorDetails(error: unknown): FileErrorDetailsDTO | undefined {
  if (StaleContentError.is(error)) {
    return {
      staleContent: {
        path: error.path,
        expectedHash: error.expectedHash,
        actualHash: error.actualHash,
      },
    };
  }
  if (PathOutsideWorkingDirectoryError.is(error)) {
    return { pathOutsideWorkingDirectory: { path: error.path } };
  }
  return undefined;
}

/**
 * Encodes an error for a layer read or a mutation result. The DTO has no field
 * for nested errors, so an `AggregateError`, such as a failed bulk write, is
 * encoded with the distinct messages of its errors.
 */
export function encodeFileError(error: unknown): FileErrorDTO {
  const asError = ensureError(error);
  const message = asError instanceof AggregateError ? describeError(asError) : asError.message;
  const details = encodeFileErrorDetails(asError);
  return details ? { name: asError.name, message, details } : { name: asError.name, message };
}

/**
 * Rebuilds the error in the result of a layer read or a mutation. Returns a
 * plain `Error` with the server's name and message when this client has no
 * class for the name, or when a typed error arrived without its details.
 * Constructing the typed class in that case would set field values that the
 * server did not send.
 */
export function decodeFileError(dto: FileErrorDTO): Error {
  if (dto.name === 'FileDeletedError') {
    return new FileDeletedError(dto.message.replace(/ \(deleted\)$/, ''));
  }
  if (dto.name === 'FileNotFoundError') {
    return new FileNotFoundError(dto.message);
  }
  const typed = dto.details ? decodeFileErrorDetails(dto.details) : null;
  if (typed && typed.name === dto.name) {
    return typed;
  }
  const error = new Error(dto.message);
  error.name = dto.name;
  return error;
}

/** Returns the typed error that a details payload describes. */
function decodeFileErrorDetails(details: FileErrorDetailsDTO): Error {
  if ('staleContent' in details) {
    const { path, expectedHash, actualHash } = details.staleContent;
    return new StaleContentError(path, expectedHash, actualHash);
  }
  return new PathOutsideWorkingDirectoryError(details.pathOutsideWorkingDirectory.path);
}
