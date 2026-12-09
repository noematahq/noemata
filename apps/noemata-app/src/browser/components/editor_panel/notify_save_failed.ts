import { toaster } from '../../ui/toaster_instance.ts';

/** Toast a "couldn't save" error, with an optional line on what happens next. */
export function notifySaveFailed(description = 'Your changes are kept here; try again.'): void {
  toaster.create({
    type: 'error',
    closable: true,
    title: 'Couldn’t save file',
    description,
  });
}
