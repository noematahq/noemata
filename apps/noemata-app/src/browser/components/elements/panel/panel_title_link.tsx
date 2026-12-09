import { chakra } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { LINK_STYLE } from '@noemata/ui';
import { useLinkAnchor } from '../link/use_link_anchor.ts';

/**
 * Wraps a panel's icon and title in a link in the link style, without a
 * trailing icon.
 */
export function PanelTitleLink(props: { to: ResolvedLinkTarget; children: ReactNode }) {
  const anchor = useLinkAnchor(props.to);
  if (anchor === undefined) {
    return <>{props.children}</>;
  }
  return (
    <chakra.a
      {...anchor.props}
      css={LINK_STYLE}
      minW="0"
      display="flex"
      alignItems="center"
      gap="sm"
    >
      {props.children}
    </chakra.a>
  );
}
