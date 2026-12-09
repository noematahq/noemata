import { describe, expect, it } from 'vitest';
import { WorkspaceAnnouncements } from './workspace_announcements.ts';

describe('WorkspaceAnnouncements', () => {
  it("sends a user's changes to that user's streams, and a change for everyone to every stream", () => {
    const announcements = new WorkspaceAnnouncements();
    const received: Record<string, string[]> = { jane: [], john: [], janeAgain: [] };
    const subscribe = (key: string, username: string) =>
      announcements.sourceFor(username).subscribe((paths) => received[key]!.push(...paths));
    subscribe('jane', 'jane');
    subscribe('john', 'john');
    const unsubscribe = subscribe('janeAgain', 'jane');

    announcements.announce(['draft.md'], { user: 'jane' });
    announcements.announce(['published.md'], 'everyone');
    unsubscribe();
    announcements.announce(['later.md'], { user: 'jane' });
    announcements.announce([], 'everyone');

    expect(received).toEqual({
      jane: ['draft.md', 'published.md', 'later.md'],
      john: ['published.md'],
      janeAgain: ['draft.md', 'published.md'],
    });
  });
});
