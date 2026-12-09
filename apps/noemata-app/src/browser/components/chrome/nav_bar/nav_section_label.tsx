import { Text } from '@chakra-ui/react';
import type { ReactNode } from 'react';

/** Small tracked heading separating the rail's sections. */
export function NavSectionLabel({ children }: { children: ReactNode }) {
  return (
    <Text
      textStyle="label"
      textTransform="uppercase"
      letterSpacing="widest"
      fontSize="2xs"
      color="fg.subtle"
      paddingX="sm"
      paddingTop="xl"
      paddingBottom="xs"
    >
      {children}
    </Text>
  );
}
