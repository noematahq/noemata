export { preview as default, preview } from '../src/preview.tsx';

/**
 * Toolbar control + default for the light/dark color mode. Declared as
 * named exports here (rather than inside `definePreview`) because the CSF4
 * factory drops top-level `globalTypes` / `initialGlobals`, while Storybook
 * still reads them from the preview module's named exports.
 */
export const globalTypes = {
  colorMode: {
    description: 'Light / dark color mode',
    toolbar: {
      title: 'Color mode',
      icon: 'contrast',
      items: [
        { value: 'light', title: 'Light', icon: 'sun' },
        { value: 'dark', title: 'Dark', icon: 'moon' },
      ],
      dynamicTitle: true,
    },
  },
};

export const initialGlobals = {
  colorMode: 'light',
};
