import type { ComponentElement } from '@noemata/frames/browser/components/component.ts';
import type { ElementCode } from '@noemata/frames/shared/blocks/nodes/blocks/code/code_element.ts';
import { CopyButton } from '../../../ui/copy_button.tsx';
import { CodeRenderer } from './code_renderer.tsx';

export const CodeComponent: ComponentElement<ElementCode> = ({ code, copy, ...options }) => (
  <CodeRenderer
    code={code}
    action={copy ? <CopyButton value={code} label="Copy" /> : undefined}
    {...options}
  />
);
