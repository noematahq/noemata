import { useContext } from 'react';
import { Button, chakra, mergeRefs } from '@chakra-ui/react';
import { LINK_STYLE, linkColorStyle } from '@noemata/ui';
import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementLink } from '@noemata/frames/shared/blocks/nodes/blocks/link/link_element.ts';
import { TintedSurfaceProvider } from '../tinted_surface_provider.tsx';
import { useBoxView } from '../util/use_box_view.ts';
import { resolveTextColorToken } from '../util/resolve_color_token.ts';
import { LinkAnchorContext } from './link_anchor_context.tsx';
import { LinkTrailingIcon } from './link_trailing_icon.tsx';
import { useLinkAnchor } from './use_link_anchor.ts';

export const LinkComponent: ComponentElement<ElementLink> = (props) => {
  const { to, display, size, icon, variant, current, color } = props;
  const anchor = useLinkAnchor(to);
  const { appearance, ref: hostRef, ...anchorProps } = useContext(LinkAnchorContext) ?? {};
  // The text inside the anchor takes `color`, so the anchor's box doesn't.
  const {
    ref: boxRef,
    surface,
    css,
    styleProps,
  } = useBoxView({
    ...props,
    color: undefined,
    fitWidth: true,
  });

  // An empty target (empty URL, or an empty required frame param) degrades
  // to plain text.
  if (anchor === undefined) {
    return <>{props.children}</>;
  }

  // `current` is decided against the frame being rendered, not the URL, so it
  // holds in a notebook or a story where there is no address bar.
  const ariaCurrent = current ? 'page' : undefined;

  if (appearance === 'overlay') {
    return (
      <a {...anchor.props} aria-current={ariaCurrent} ref={hostRef} {...anchorProps}>
        {props.children}
      </a>
    );
  }

  if (appearance === 'text') {
    return (
      <chakra.a
        {...anchor.props}
        aria-current={ariaCurrent}
        ref={hostRef}
        {...anchorProps}
        css={LINK_STYLE}
      >
        {props.children}
      </chakra.a>
    );
  }

  const inline = display !== 'button';
  const colorToken = resolveTextColorToken(color);
  // TODO: use RouterLink from tanstack
  // Box props apply to the anchor; its text remains content-sized. Without an
  // authored width, the anchor fits its content inside a stretching flex or grid
  // container. `inline` is the button recipe's `link` variant: the first chart
  // color, underlined under the text and, unless `icon` is false, a trailing
  // chevron, an external-link icon for an external target, or a file icon for a
  // file. `button` uses the recipe's `variant`, `secondary` by default.
  return (
    <Button
      asChild
      variant={inline ? 'link' : variant}
      size={size}
      {...styleProps}
      css={{ ...(inline && colorToken !== undefined && linkColorStyle(colorToken)), ...css }}
    >
      <a
        {...anchor.props}
        aria-current={ariaCurrent}
        ref={mergeRefs(hostRef, boxRef)}
        {...anchorProps}
      >
        <TintedSurfaceProvider surface={surface}>{props.children}</TintedSurfaceProvider>
        {inline && icon ? <LinkTrailingIcon icon={anchor.icon} /> : null}
      </a>
    </Button>
  );
};
