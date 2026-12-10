import { useRouter } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementRedirect } from '@noemata/frames/shared/blocks/nodes/blocks/redirect/redirect_element.ts';
import { toaster } from '../../../ui/toaster_instance.ts';
import { isExternalHref } from '../link/external_href.ts';
import { useLinkAnchor } from '../link/use_link_anchor.ts';
import { isKnownRoute } from '../../../routes/is_known_route.ts';

/**
 * Navigates to the resolved target once and replaces the current history
 * entry. Known app routes use the router; other URLs load in the browser. Shows
 * the optional notification and renders nothing.
 */
export const RedirectComponent: ComponentElement<ElementRedirect> = ({ to, notify }) => {
  const anchor = useLinkAnchor(to);
  const router = useRouter();
  const redirected = useRef(false);
  const href = anchor?.props.href;
  useEffect(() => {
    if (href === undefined || redirected.current) {
      return;
    }
    redirected.current = true;
    if (notify !== null) {
      toaster.create({ type: notify.level, title: notify.message });
    }
    const known = !isExternalHref(href) && isKnownRoute(router, href);
    if (known) {
      void router.navigate({ href, replace: true });
    } else {
      window.location.replace(href);
    }
  }, [href, notify, router]);
  return null;
};
