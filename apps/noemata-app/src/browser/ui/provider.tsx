import { ChakraProvider } from '@chakra-ui/react';
import { system } from '@noemata/ui';
import {
  ColorModeProvider,
  type ColorModeProviderProps,
} from './color_mode/color_mode_provider.tsx';

export function ChakraUIProvider(props: ColorModeProviderProps) {
  return (
    <ChakraProvider value={system}>
      <ColorModeProvider {...props} />
    </ChakraProvider>
  );
}
