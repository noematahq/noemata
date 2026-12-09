import type { ComponentPropsWithRef, ReactNode } from 'react';
import type { IconFile, IconSource } from '@noemata/frames-store/icon_source.ts';
import { useColorMode } from '../../ui/color_mode/use_color_mode.ts';
import { DataIcon } from '../elements/util/data_icon.tsx';
import { WorkspaceSvgImage } from './workspace_svg_image.tsx';

/** Props that Chakra's `Icon` passes to its child, forwarded to the rendered element. */
type ForwardedProps = Pick<ComponentPropsWithRef<'svg'>, 'className' | 'aria-hidden' | 'focusable'>;

/**
 * Renders an icon name with {@link DataIcon}, or an SVG file at its workspace
 * path with {@link WorkspaceSvgImage}. An icon with one file per color mode
 * shows the file for the current mode. `fallback` shows while the icon loads.
 */
export function IconSourceGlyph({
  icon,
  fallback,
  ...props
}: { icon: IconSource; fallback: ReactNode } & ForwardedProps) {
  return typeof icon === 'string' ? (
    <DataIcon name={icon} fallback={fallback} {...props} />
  ) : (
    <IconFileImage file={icon.file} fallback={fallback} {...props} />
  );
}

function IconFileImage({
  file,
  fallback,
  className,
  'aria-hidden': ariaHidden,
}: { file: IconFile; fallback: ReactNode } & ForwardedProps) {
  const { colorMode } = useColorMode();
  const path = typeof file === 'string' ? file : colorMode === 'dark' ? file.dark : file.light;
  return (
    <WorkspaceSvgImage
      path={path}
      fallback={fallback}
      className={className}
      aria-hidden={ariaHidden}
    />
  );
}
