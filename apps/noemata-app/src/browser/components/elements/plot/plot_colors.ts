/** A captured categorical colour scale — the base colours, before any fading. */
export interface BaseColors {
  domain: string[];
  range: string[];
}

/** Same hue, lower opacity — fades a series without changing its colour. */
export function translucent(color: string, percent = 22): string {
  return `color-mix(in srgb, ${color} ${percent}%, transparent)`;
}

/**
 * The colour range to hand Plot, expanded to one entry per series (the domain),
 * cycling the palette the way Plot would. While hovering a legend entry, every
 * other series drops in opacity; with nothing hovered the base colours pass
 * through unchanged. Building this per series — not per palette slot — is what
 * keeps the fade correct once series outnumber the palette: colour-collision
 * twins fade independently, and series past the palette length can be hovered
 * at all (a slot-length range would cycle and conflate them).
 */
export function shadedRange(base: BaseColors, hovered: string | null): string[] {
  return base.domain.map((label, index) => {
    const color = base.range[index % base.range.length];
    return hovered === null || label === hovered ? color : translucent(color);
  });
}
