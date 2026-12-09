import { useEffect, useMemo, useState } from 'react';
import type { NoemataEditorTheme } from '../../editor/editor.tsx';
import { bracketHighlight, editorChromeColors } from '../../editor/themes.ts';
import { tokenToCSSVar } from '../../components/elements/util/resolve_color_token.ts';
import { resolveCssColor } from '../../components/elements/util/resolve_css_color.ts';
import { SYNTAX_HUES } from '../syntax_palette.ts';

type Mode = 'light' | 'dark';

/** The editor's surface and punctuation, drawn from Chakra tokens, plus the
 *  color mode those tokens resolved under. */
interface ResolvedSurface {
  mode: Mode;
  bg: string;
  fg: string;
  muted: string;
  error: string;
}

/**
 * First-paint values, mirroring the Chakra tokens resolved below. Used until the
 * post-mount effect reads the live `var(--chakra-…)` values — never black, so
 * the editor never flashes a dark surface before tokens resolve.
 */
const FALLBACKS: Record<Mode, Omit<ResolvedSurface, 'mode'>> = {
  light: { bg: '#ffffff', fg: '#18181b', muted: '#71717a', error: '#c62828' },
  dark: { bg: '#0f1115', fg: '#e6e6e6', muted: '#8b8b94', error: '#ef5350' },
};

/** Parse `rgb(r, g, b)` / `rgba(...)` into `#rrggbb`. */
function rgbToHex(rgb: string): string | undefined {
  const parts = rgb.match(/\d+/g);
  if (!parts || parts.length < 3) {
    return undefined;
  }
  return `#${parts
    .slice(0, 3)
    .map((value) => Number(value).toString(16).padStart(2, '0'))
    .join('')}`;
}

/** Whether a `#rrggbb` color is dark (perceived luminance below the midpoint). */
function isDark(hex: string): boolean {
  const n = Number.parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 0xff;
  const g = (n >> 8) & 0xff;
  const b = n & 0xff;
  return (0.299 * r + 0.587 * g + 0.114 * b) / 255 < 0.5;
}

/**
 * Resolve a Chakra color token (e.g. `bg`, `fg.muted`) to a concrete `#rrggbb`
 * for the active color mode. Monaco themes need hex, not a `var(--chakra-…)`
 * reference, so the variable is read back off a probe ({@link resolveCssColor}).
 * Keeping the surface and punctuation token-driven is what ties the editor to
 * the design system instead of a borrowed palette.
 *
 * Returns `fallback` when the variable hasn't cascaded yet: a non-rendered probe
 * resolves `color` to pure black, and no Chakra surface token is pure black.
 */
export function resolveToken(token: string, fallback: string): string {
  if (typeof document === 'undefined') {
    return fallback;
  }
  const value = resolveCssColor(document.body, tokenToCSSVar(token));
  const resolved = value === null ? undefined : rgbToHex(value);
  return resolved && resolved !== '#000000' ? resolved : fallback;
}

/**
 * Resolve the surface from the live tokens and derive the color mode from the
 * resolved background itself — so the editor's light/dark decision always
 * matches the surface it's actually painted on, rather than a separate
 * color-mode hook that can fall out of sync.
 */
function resolveSurface(): ResolvedSurface {
  const probedBg = resolveToken('bg', FALLBACKS.light.bg);
  const mode: Mode = isDark(probedBg) ? 'dark' : 'light';
  const fallback = FALLBACKS[mode];
  return {
    mode,
    bg: probedBg,
    fg: resolveToken('fg', fallback.fg),
    muted: resolveToken('fg.muted', fallback.muted),
    error: resolveToken('fg.error', fallback.error),
  };
}

function buildTheme(surface: ResolvedSurface): NoemataEditorTheme {
  const { mode } = surface;
  const overlay = mode === 'dark' ? '#ffffff' : '#000000';
  const hue = (name: keyof typeof SYNTAX_HUES) => SYNTAX_HUES[name][mode].replace(/^#/, '');

  return {
    base: mode === 'dark' ? 'vs-dark' : 'vs',
    colors: {
      'editor.background': surface.bg,
      'editorGutter.background': surface.bg,
      'editor.foreground': surface.fg,
      'editorError.foreground': surface.error,
      'editorError.background': '#00000000',
      'editorGutter.errorBackground': surface.error,
      ...editorChromeColors(overlay),
      // Quiet the braces to the punctuation color (see `bracketHighlight`).
      ...bracketHighlight(surface.muted),
    },
    rules: [
      { token: 'string.key.json', foreground: hue('attr') },
      { token: 'string.value.json', foreground: hue('string') },
      { token: 'string', foreground: hue('string') },
      { token: 'number', foreground: hue('attr') },
      { token: 'keyword.json', foreground: hue('attr') },
      { token: 'keyword', foreground: hue('attr') },
      { token: 'delimiter', foreground: surface.muted.replace(/^#/, '') },
    ],
  };
}

export function useEditorTheme(): NoemataEditorTheme {
  const [surface, setSurface] = useState<ResolvedSurface>(() => ({
    mode: 'light',
    ...FALLBACKS.light,
  }));

  useEffect(() => {
    const update = () => setSurface(resolveSurface());
    update();
    // Re-resolve on any color-mode switch. Observing the document element's
    // attributes catches next-themes' class toggle (and Storybook's) regardless
    // of which mechanism flips the mode, so surface + syntax never disagree.
    const observer = new MutationObserver(update);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    return () => observer.disconnect();
  }, []);

  return useMemo(() => buildTheme(surface), [surface]);
}
