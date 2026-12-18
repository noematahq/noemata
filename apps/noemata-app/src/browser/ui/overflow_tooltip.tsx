import { cloneElement, useRef, useState } from 'react';
import type { ReactElement, Ref } from 'react';
import { Tooltip } from './tooltip.tsx';

/** Whether `element` or one of its descendants clips its text horizontally. */
function isClipped(element: HTMLElement): boolean {
  if (element.scrollWidth > element.clientWidth) {
    return true;
  }
  for (const descendant of element.querySelectorAll('*')) {
    if (descendant.scrollWidth > descendant.clientWidth) {
      return true;
    }
  }
  return false;
}

/**
 * Shows the full text of `children` in a tooltip when the text is truncated.
 * The check runs when the tooltip would open, so a value that fits shows no
 * tooltip. The child must accept a ref and must truncate itself or contain the
 * element that truncates. The tooltip takes the child's `ref`.
 */
export function OverflowTooltip({
  children,
}: {
  children: ReactElement<{ ref?: Ref<HTMLElement> }>;
}) {
  const triggerRef = useRef<HTMLElement>(null);
  const [text, setText] = useState<string | null>(null);
  return (
    <Tooltip
      content={text}
      open={text !== null}
      onOpenChange={({ open }) => {
        const trigger = triggerRef.current;
        setText(open && trigger !== null && isClipped(trigger) ? trigger.textContent : null);
      }}
      openDelay={300}
    >
      {cloneElement(children, { ref: triggerRef })}
    </Tooltip>
  );
}
