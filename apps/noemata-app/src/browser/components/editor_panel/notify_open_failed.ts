import { FileNotFoundError } from '@noemata/cwd/file_system';
import { toaster } from '../../ui/toaster_instance.ts';

/** Toast that the file at `path` could not be opened, with the read `error`. */
export function notifyOpenFailed(path: string, error: unknown): void {
  toaster.create({
    type: 'error',
    closable: true,
    title: 'Couldn’t open file',
    description: FileNotFoundError.is(error)
      ? `${path} does not exist in this workspace.`
      : error instanceof Error
        ? error.message
        : String(error),
  });
}
