import type { PathChangeSource } from '@noemata/cwd/file_layer/changes';

/**
 * The change streams that receive an announcement: the streams of one user,
 * or every stream of the server.
 */
export type AnnouncementAudience = 'everyone' | { user: string };

interface Subscription {
  username: string;
  listener: (paths: readonly string[]) => void;
}

/**
 * Sends the paths this server changed in a file store to the change streams.
 * No watcher reports changes in a file store. A write to a user's draft is
 * sent to that user's change streams, and a publication is sent to every
 * stream. The browser polls for changes that another server or the CLI makes.
 */
export class WorkspaceAnnouncements {
  private readonly subscriptions = new Set<Subscription>();

  announce(paths: readonly string[], audience: AnnouncementAudience): void {
    if (paths.length === 0) {
      return;
    }
    for (const { username, listener } of this.subscriptions) {
      if (audience === 'everyone' || audience.user === username) {
        listener(paths);
      }
    }
  }

  /** Returns the source of the announcements that one user's change streams receive. */
  sourceFor(username: string): PathChangeSource {
    return {
      subscribe: (listener) => {
        const subscription: Subscription = { username, listener };
        this.subscriptions.add(subscription);
        return () => {
          this.subscriptions.delete(subscription);
        };
      },
    };
  }
}
