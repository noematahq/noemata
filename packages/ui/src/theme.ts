import { createSystem, defaultConfig, defineConfig } from '@chakra-ui/react';
import { accordionRecipe } from './accordion_recipe.ts';
import { animationStyles } from './animation_styles.ts';
import { badgeRecipe } from './badge_recipe.ts';
import { buttonRecipe } from './button_recipe.ts';
import { cardRecipe } from './card_recipe.ts';
import { chartColors } from './chart_colors.ts';
import { checkboxRecipe } from './checkbox_recipe.ts';
import { comboboxRecipe } from './combobox_recipe.ts';
import { dialogRecipe } from './dialog_recipe.ts';
import { iconRecipe } from './icon_recipe.ts';
import { inputRecipe } from './input_recipe.ts';
import { layerStyles } from './layer_styles.ts';
import { menuRecipe } from './menu_recipe.ts';
import { popoverRecipe } from './popover_recipe.ts';
import { progressRecipe } from './progress_recipe.ts';
import { segmentGroupRecipe } from './segment_group_recipe.ts';
import { splitterRecipe } from './splitter_recipe.ts';
import { switchRecipe } from './switch_recipe.ts';
import { tableRecipe } from './table_recipe.ts';
import { tooltipRecipe } from './tooltip_recipe.ts';
import { textStyles } from './text_styles.ts';

const config = defineConfig({
  conditions: {
    containerMd: '@container (min-width: 48em)',
    containerLg: '@container (min-width: 64em)',
    containerXl: '@container (min-width: 80em)',
  },
  globalCss: {
    body: {
      // Sets the inherited font and size for body text.
      fontFamily: 'body',
      fontSize: 'sm',
    },
    // Multi-line text entry is written as prose. A textarea that must keep
    // monospace metrics sets its own font family.
    textarea: {
      fontFamily: 'prose',
    },
    // Round the default line height up to a 4px multiple.
    '*': {
      lineHeight: 'round(up, 1.5em, 4px)',
    },
    // Sets the stroke width on Lucide and react-icons SVGs without affecting plot marks.
    'svg[stroke="currentColor"][stroke-width]': {
      strokeWidth: '1.5',
    },
    // Reduces animation and transition durations when the OS requests reduced motion.
    '*, *::before, *::after': {
      _motionReduce: {
        animationDuration: '0.01ms !important',
        animationIterationCount: '1 !important',
        transitionDuration: '0.01ms !important',
        scrollBehavior: 'auto !important',
      },
    },
  },
  theme: {
    tokens: {
      colors: {
        /** Brand color scale used by Chakra's `colorPalette="brand"`. */
        brand: {
          50: { value: '#FFEBF5' },
          100: { value: '#FFCCE7' },
          200: { value: '#FF99CF' },
          300: { value: '#FF66B8' },
          400: { value: '#FF33A0' },
          500: { value: '#FF0088' },
          600: { value: '#D60072' },
          700: { value: '#A8005A' },
          800: { value: '#7A0041' },
          900: { value: '#4D0029' },
          950: { value: '#2E0018' },
        },
        'dark-moss': {
          900: { value: '#021B1B' },
        },
      },
      fonts: {
        /** UI text, headings, and code use the font selected by importing one monospace `@noemata/ui/fonts/*.css` file. */
        heading: { value: 'var(--font-mono), monospace' },
        body: { value: 'var(--font-mono), monospace' },
        mono: { value: 'var(--font-mono), monospace' },
        /** Prose and multi-line text entry use the `--font-prose` font from `@noemata/ui/fonts/inter.css`. */
        prose: { value: 'var(--font-prose), sans-serif' },
      },
      fontSizes: {
        /** Project font-size scale. `2xs` extends Chakra's scale. */
        '2xs': { value: '0.5rem' }, // 8px
        xs: { value: '0.625rem' }, // 10px (was 12px)
        sm: { value: '0.75rem' }, // 12px (was 14px)
        md: { value: '0.875rem' }, // 14px (was 16px)
        lg: { value: '1rem' }, // 16px (was 18px)
        xl: { value: '1.125rem' }, // 18px (was 20px)
      },
      easings: {
        /** Easing used by drawer transitions. */
        emphasized: { value: 'cubic-bezier(0.32, 0.72, 0, 1)' },
      },
      sizes: {
        /** Shared minimum width and maximum height for dropdown surfaces. */
        dropdownMinWidth: { value: '10rem' }, // 160px
        dropdownMaxHeight: { value: '20rem' }, // 320px
        /** Minimum width reserved for a panel title. */
        panelTitleMin: { value: '6rem' }, // 96px
      },
      lineHeights: {
        /** Line-height tokens use multiples of 4px. */
        tight: { value: '0.75rem' }, // 12px
        shorter: { value: '1rem' }, // 16px
        short: { value: '1rem' }, // 16px
        moderate: { value: '1.25rem' }, // 20px
        base: { value: '1.25rem' }, // 20px
        tall: { value: '1.5rem' }, // 24px
        taller: { value: '2rem' }, // 32px
      },
      spacing: {
        /** Named spacing scale for authored `Spacing` values. Chakra's numeric scale remains available. */
        none: { value: '0' },
        '2xs': { value: '0.125rem' }, // 2px
        xs: { value: '0.25rem' }, // 4px
        sm: { value: '0.5rem' }, // 8px
        md: { value: '0.75rem' }, // 12px
        lg: { value: '1rem' }, // 16px
        xl: { value: '1.5rem' }, // 24px
        '2xl': { value: '2rem' }, // 32px
      },
    },
    semanticTokens: {
      colors: {
        /** Background color for the app's top bar. */
        'bg.chrome': {
          value: { base: '{colors.gray.50}', _dark: '{colors.gray.950}' },
        },
        /** Semantic color tokens for the brand palette. Apply the palette explicitly to primary actions. */
        brand: {
          solid: { value: '{colors.brand.500}' },
          contrast: { value: 'white' },
          fg: { value: { base: '{colors.brand.300}', _dark: '{colors.brand.300}' } },
          muted: { value: { base: '{colors.brand.50}', _dark: '{colors.brand.900}' } },
          subtle: { value: { base: '{colors.brand.200}', _dark: '{colors.brand.800}' } },
          emphasized: { value: { base: '{colors.brand.300}', _dark: '{colors.brand.700}' } },
          focusRing: { value: '{colors.brand.500}' },
        },
        chart: chartColors,
      },
    },
    textStyles,
    layerStyles,
    animationStyles,
    recipes: {
      badge: badgeRecipe,
      button: buttonRecipe,
      icon: iconRecipe,
      input: inputRecipe,
    },
    slotRecipes: {
      accordion: accordionRecipe,
      card: cardRecipe,
      checkbox: checkboxRecipe,
      combobox: comboboxRecipe,
      dialog: dialogRecipe,
      menu: menuRecipe,
      popover: popoverRecipe,
      progress: progressRecipe,
      segmentGroup: segmentGroupRecipe,
      splitter: splitterRecipe,
      switch: switchRecipe,
      table: tableRecipe,
      tooltip: tooltipRecipe,
    },
  },
});

export const system = createSystem(defaultConfig, config);
