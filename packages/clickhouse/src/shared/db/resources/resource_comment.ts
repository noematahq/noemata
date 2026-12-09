import type { ResourceOwner } from '@noemata/db/resources/installed_resources.ts';

/** Returns the JSON comment that records a resource's declaration and the frame id of its resources file. */
export function resourceComment(owner: ResourceOwner): string {
  return JSON.stringify({ noemata: { declaration: owner.declaration, frame_id: owner.frame_id } });
}
