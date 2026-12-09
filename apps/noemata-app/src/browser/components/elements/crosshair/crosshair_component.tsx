import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementCrosshair } from '@noemata/frames/shared/blocks/nodes/blocks/crosshair/crosshair_element.ts';
import { CrosshairProvider } from './crosshair_provider.tsx';

/**
 * Component for `@element/crosshair`. Renders no UI of its own — it mounts a
 * `CrosshairProvider` carrying the resolved settings and (when available) the
 * `commitBrush` dispatcher around its children, so charts below share one
 * synced crosshair, tooltip, and brush.
 */
export const CrosshairComponent: ComponentElement<ElementCrosshair> = (props) => {
  const { settings, commitBrush, children } = props;

  return (
    <CrosshairProvider settings={settings} commitBrush={commitBrush}>
      {children}
    </CrosshairProvider>
  );
};
