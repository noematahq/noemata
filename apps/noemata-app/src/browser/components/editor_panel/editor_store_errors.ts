import type { ReadOnlyAccess } from './file_access.ts';

/** A save of a file whose access is a {@link ReadOnlyAccess}. */
export class ReadOnlyFileError extends Error {
  readonly path: string;
  readonly access: ReadOnlyAccess;
  constructor(path: string, access: ReadOnlyAccess) {
    super(readOnlyMessage(path, access));
    this.name = 'ReadOnlyFileError';
    this.path = path;
    this.access = access;
  }
  static is(error: unknown): error is ReadOnlyFileError {
    return error instanceof ReadOnlyFileError;
  }
}

function readOnlyMessage(path: string, access: ReadOnlyAccess): string {
  switch (access.type) {
    case 'no_writable_layer':
      return `No layer of this workspace accepts writes to "${path}".`;
    case 'managed':
      return `"${path}" is installed by ${access.integrationId} and cannot be saved.`;
    case 'pack_manifest':
      return `"${path}" is a pack manifest that the integration install writes and cannot be saved.`;
  }
}
