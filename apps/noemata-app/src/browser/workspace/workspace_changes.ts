import type { APIClient } from '@noemata/specs/api/api_client.ts';
import { ensureError } from '@noemata/std/error.ts';
import type { Unsubscribe } from '@noemata/std-types/unsubscribe.ts';
import type { ChangeStreamEventDTO } from '@noemata/specs/api/working_directory/working_directory_specs.ts';
import type { RevisionPin } from '@noemata/cwd-api-client/revision_pin.ts';
import { followHead } from './follow_head.ts';

export interface WorkspaceChangesOptions {
  /** The server's change stream, such as an `HTTPChangeSource`. */
  source: { subscribe(listener: (notice: ChangeStreamEventDTO) => void): Unsubscribe };
  client: APIClient;
  /** The pin that the file layers send with their requests, or `null` when no layer reads a pinned revision of the deployment. */
  pin: RevisionPin | null;
  /** Receives the error when the head cannot be read. The subscribers are still notified. */
  onError: (error: Error) => void;
  /** The signal that aborts when the workspace is disposed. */
  signal: AbortSignal;
}

/**
 * Notifies its subscribers, the watchers of the browser's file layers, once
 * per event of the server's change stream. Before it notifies them, it moves
 * the pin to the deployment's head. For a `ready` event, the head is the one
 * in the event. For a batch of changed paths, {@link followHead} reads the
 * head from the server. The working directory then lists once, at the new
 * revision. The class subscribes to the change stream while it has
 * subscribers.
 */
export class WorkspaceChanges {
  private readonly options: WorkspaceChangesOptions;
  private readonly listeners = new Set<() => void>();
  private unsubscribe: Unsubscribe | null = null;

  constructor(options: WorkspaceChangesOptions) {
    this.options = options;
  }

  subscribe(listener: () => void): Unsubscribe {
    this.listeners.add(listener);
    this.unsubscribe ??= this.options.source.subscribe((notice) => void this.announce(notice));
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.unsubscribe?.();
        this.unsubscribe = null;
      }
    };
  }

  private async announce(notice: ChangeStreamEventDTO): Promise<void> {
    const { client, pin, signal } = this.options;
    if (pin !== null) {
      if ('ready' in notice) {
        if (notice.ready.head !== null) {
          pin.move(notice.ready.head);
        }
      } else {
        await followHead({ client, pin, signal }).catch((error: unknown) => {
          if (!signal.aborted) {
            this.options.onError(ensureError(error));
          }
        });
      }
    }
    if (!signal.aborted) {
      this.listeners.forEach((listener) => listener());
    }
  }
}
