import { ThemeProvider, type ThemeProviderProps } from 'next-themes';

export interface ColorModeProviderProps extends ThemeProviderProps {}

/**
 * `next-themes` renders an inline script that sets the theme before hydration.
 * The app renders on the client only, where React does not execute a rendered
 * script and reports an executable one in development. The data block type
 * makes the script inert; `next-themes` applies the theme from an effect.
 */
const INERT_SCRIPT_PROPS = { type: 'application/json' } as const;

export function ColorModeProvider(props: ColorModeProviderProps) {
  return (
    <ThemeProvider
      attribute="class"
      defaultTheme="dark"
      disableTransitionOnChange
      scriptProps={INERT_SCRIPT_PROPS}
      {...props}
    />
  );
}
