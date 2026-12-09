const OWNER_COMMENT_PREFIX = 'Managed by the Noemata deployment ';

/** Returns the table comment that records `deployment` as the owner of a table. */
export function tableOwnerComment(deployment: string): string {
  return `${OWNER_COMMENT_PREFIX}${deployment}`;
}

/**
 * Returns the deployment that the table comment `comment` records as the
 * table's owner, or `null` for a comment that records none.
 */
export function tableOwner(comment: string): string | null {
  const deployment = comment.startsWith(OWNER_COMMENT_PREFIX)
    ? comment.slice(OWNER_COMMENT_PREFIX.length)
    : '';
  return deployment === '' ? null : deployment;
}
