const SESSION_ID_KEY = 'noemata.session.id';

/**
 * Return a stable per-tab session identifier. The id is persisted in
 * `sessionStorage` so it survives same-tab navigations and refreshes but
 * is unique per tab. Falls back to a fresh id when `sessionStorage` is
 * unavailable (private browsing, storage quota).
 */
export function getSessionId(): string {
  try {
    const existing = sessionStorage.getItem(SESSION_ID_KEY);
    if (existing) {
      return existing;
    }
    const id = crypto.randomUUID();
    sessionStorage.setItem(SESSION_ID_KEY, id);
    return id;
  } catch {
    return crypto.randomUUID();
  }
}
