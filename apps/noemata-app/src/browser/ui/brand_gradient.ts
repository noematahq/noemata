/**
 * The brand mark gradient (cyan → pink → yellow). A fixed multi-stop brand
 * gradient the token scale can't express, so it lives here as the single source
 * shared by `AgentIcon`, `GradientIcon`, and any non-SVG surface via
 * `brandGradientCss`.
 */
export const BRAND_GRADIENT_STOPS = [
  { offset: 0, color: '#00CCFF' },
  { offset: 0.5, color: '#FF67BD' },
  { offset: 1, color: '#FFE017' },
] as const;

function withAlpha(hex: string, alpha: number): string {
  const value = parseInt(hex.slice(1), 16);
  const r = (value >> 16) & 255;
  const g = (value >> 8) & 255;
  const b = value & 255;
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

/**
 * The brand gradient as a top-to-bottom CSS `linear-gradient` (matching the SVG
 * `GradientIcon` direction) for painting non-SVG surfaces — e.g. an avatar
 * circle background. `alpha` tunes the stop opacity so it can match the icon's
 * 0.5 (light) / 0.8 (dark) fill.
 */
export function brandGradientCss(alpha = 1): string {
  const stops = BRAND_GRADIENT_STOPS.map(
    (stop) => `${withAlpha(stop.color, alpha)} ${stop.offset * 100}%`,
  ).join(', ');
  return `linear-gradient(to bottom, ${stops})`;
}
