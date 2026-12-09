import { useEffect } from 'react';
import type { ResolvedFileTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { fileOfHref } from '../../pages/workspace/file_href.ts';
import { interceptedAnchor } from '../../routes/intercepted_anchor.ts';

/**
 * Opens the file a clicked file link names with `open`, in place of loading
 * the link's URL. Handles the clicks {@link interceptedAnchor} accepts, so a
 * modified click opens the file in a new tab, and a click a host
 * cancelled, such as a `peek` row's, stays with the host.
 */
export function useFileLinkInterceptor(open: (file: ResolvedFileTarget['file']) => void): void {
  useEffect(() => {
    function handleClick(event: MouseEvent) {
      const anchor = interceptedAnchor(event);
      const file = anchor === null ? null : fileOfHref(anchor);
      if (file === null) {
        return;
      }
      event.preventDefault();
      open(file);
    }
    // React dispatches its handlers from the root container inside `body`, and
    // the route interceptor listens on `document`. A listener on `body` runs
    // after a host cancels the click and before the router navigates.
    document.body.addEventListener('click', handleClick);
    return () => {
      document.body.removeEventListener('click', handleClick);
    };
  }, [open]);
}
