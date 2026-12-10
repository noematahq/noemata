import type { ReactNode } from 'react';
import { LuPencil } from 'react-icons/lu';
import type { ResolvedLinkTarget } from '@noemata/frames/shared/blocks/nodes/blocks/link/resolved_link_target.ts';
import { IconButton } from '../../../ui/icon_button.tsx';
import { Tooltip } from '../../../ui/tooltip.tsx';
import { useLinkAnchor } from '../link/use_link_anchor.ts';

/**
 * Renders a pencil button for a done step. The button either reopens the step
 * through `onClick` or links to the page that edits it through `to`. A
 * disabled link renders as a disabled button without an `href`.
 */
export function StepEditButton(
  props: { title: string; disabled: boolean } & (
    { onClick: () => void } | { to: ResolvedLinkTarget | undefined }
  ),
) {
  const anchor = useLinkAnchor('to' in props ? (props.to ?? null) : null);
  const label = `Edit ${props.title}`;
  const button = {
    'aria-label': label,
    size: '2xs',
    variant: 'ghost',
    colorPalette: 'gray',
    color: 'fg.muted',
  } as const;
  let control: ReactNode;
  if ('onClick' in props) {
    control = (
      <IconButton {...button} disabled={props.disabled} onClick={props.onClick}>
        <LuPencil />
      </IconButton>
    );
  } else if (anchor === undefined) {
    return null;
  } else if (props.disabled) {
    control = (
      <IconButton {...button} disabled>
        <LuPencil />
      </IconButton>
    );
  } else {
    control = (
      <IconButton {...button} asChild>
        <a {...anchor.props}>
          <LuPencil />
        </a>
      </IconButton>
    );
  }
  return (
    <Tooltip content={label} openDelay={300}>
      {control}
    </Tooltip>
  );
}
