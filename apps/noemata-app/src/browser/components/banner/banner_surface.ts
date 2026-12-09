import type { SystemStyleObject } from '@chakra-ui/react';
import { resolveTintedSurface, surfaceStyles } from '../elements/tinted_surface.ts';

/** The tints a banner takes, named as `@block/banner`'s `color`. */
export type BannerTone = 'error' | 'warning' | 'success' | 'info';

function bannerSurfaceOf(tone: BannerTone): SystemStyleObject {
  return surfaceStyles(resolveTintedSurface(tone), { border: true });
}

/**
 * The styles of a banner's box per tone: the `subtle` fill with an inset
 * border, as `@block/banner` draws them. One object per tone, so the `css`
 * prop keeps its identity across renders.
 */
export const BANNER_SURFACE_STYLES: Record<BannerTone, SystemStyleObject> = {
  error: bannerSurfaceOf('error'),
  warning: bannerSurfaceOf('warning'),
  success: bannerSurfaceOf('success'),
  info: bannerSurfaceOf('info'),
};
