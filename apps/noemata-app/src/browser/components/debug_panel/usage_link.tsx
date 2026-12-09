import { Button } from '@chakra-ui/react';
import { LinkTrailingIcon } from '../elements/link/link_trailing_icon.tsx';

export interface UsageLinkProps {
  href: string;
  children: string;
}

/** Links to a `+/manage` usage report. */
export function UsageLink({ href, children }: UsageLinkProps) {
  return (
    <Button asChild size="xs" variant="link" alignSelf="flex-start">
      <a href={href}>
        {children}
        <LinkTrailingIcon icon="chevron" />
      </a>
    </Button>
  );
}
