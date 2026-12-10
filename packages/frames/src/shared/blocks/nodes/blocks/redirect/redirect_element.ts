import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';

interface ElementRedirectInput {
  /** The resolved target, or `null` when it resolved empty and the redirect does nothing. */
  to: ResolvedLinkTarget | null;
  /** The notification to show after navigating, or `null` without one. */
  notify: { level: 'success' | 'error'; message: string } | null;
}

export type ElementRedirect = {
  '@element/redirect': ElementRedirectInput;
};
