import type { ReactPreview, ReactTypes } from '@storybook/react-vite';
import { definePreview } from '@storybook/react-vite';
import addonA11y from '@storybook/addon-a11y';
import addonDocs, { type DocsTypes } from '@storybook/addon-docs';
import addonOnboarding from '@storybook/addon-onboarding';
import { ChakraProvider } from '@chakra-ui/react';
import { ThemeProvider } from 'next-themes';
import { system } from '@noemata/ui';
//@ts-expect-error cannot find CSS
import './preview.css';

/** @public Stories import it through `.storybook/preview.ts`, which knip does not resolve. */
export const preview: ReactPreview<
  ReactTypes &
    DocsTypes & {
      csf4: true;
    }
> = definePreview({
  addons: [addonA11y(), addonDocs(), addonOnboarding],
  decorators: [
    (Story, context) => {
      const colorMode = (context.globals.colorMode as 'light' | 'dark') ?? 'light';
      return (
        <ThemeProvider attribute="class" forcedTheme={colorMode} disableTransitionOnChange>
          <ChakraProvider value={system}>
            <Story />
          </ChakraProvider>
        </ThemeProvider>
      );
    },
  ],
  parameters: {
    measure: {
      disable: true,
    },
    outline: {
      disable: true,
    },
    docs: {
      codePanel: true,
    },
  },
});
