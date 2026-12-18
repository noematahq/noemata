// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { ChakraProvider, defaultSystem } from '@chakra-ui/react';
import type { ReactNode } from 'react';
import type { ComponentProps } from '@noemata/frames/browser/components/component.ts';
import { kvValueKey } from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_value_key.ts';
import type { ElementKVInput } from '@noemata/frames/shared/blocks/nodes/blocks/kv/kv_element.ts';
import { KvComponent } from './kv_component.tsx';

afterEach(() => {
  cleanup();
});

type KvProps = ComponentProps<ElementKVInput>;

type KvChildren = NonNullable<KvProps['children']>;

function stylesFor(el: Element): string {
  const classes = Array.from(el.classList).filter((cls) => cls.startsWith('css-'));
  return Array.from(document.querySelectorAll('style'))
    .map((style) => style.textContent ?? '')
    .filter((text) => classes.some((cls) => text.includes(`.${cls}`)))
    .join('\n');
}

function renderKv(
  input: Omit<KvProps, 'accordion' | 'direction' | 'variant' | 'children'> & {
    accordion?: boolean;
    direction?: KvProps['direction'];
    variant?: KvProps['variant'];
    /** Values written positionally; the element takes them keyed by column. */
    children?: Omit<KvChildren, 'values' | 'titles'> & {
      values?: ReactNode[];
      /** Section headers written by section index. */
      titles?: Record<number, string>;
    };
  },
) {
  const { children, ...rest } = input;
  const props: KvProps = {
    accordion: false,
    direction: 'column',
    variant: 'plain',
    ...rest,
    children: {
      ...children,
      titles: { ...children?.titles },
      values: Object.fromEntries(
        (children?.values ?? []).map((node, index) => [kvValueKey(index), node]),
      ),
    },
  };
  return render(
    <ChakraProvider value={defaultSystem}>
      <KvComponent {...props} />
    </ChakraProvider>,
  );
}

describe('KvComponent', () => {
  it('renders labels, values, and grouped section titles', () => {
    const { getByText } = renderKv({
      sections: [
        { columns: [{ label: 'Service', empty: false, block: false, tracks: 1 }] },
        {
          columns: [
            { label: 'Error rate', empty: false, block: false, tracks: 1 },
            { label: 'Requests', empty: false, block: false, tracks: 1 },
          ],
        },
      ],
      children: {
        titles: { 0: 'Identity', 1: 'Traffic' },
        values: [
          <span key="0">checkout</span>,
          <span key="1">85%</span>,
          <span key="2">1,200</span>,
        ],
      },
    });

    // getByText throws if absent, so reaching each assertion is the check.
    expect(getByText('Identity')).toBeTruthy();
    expect(getByText('Traffic')).toBeTruthy();
    expect(getByText('Service')).toBeTruthy();
    expect(getByText('checkout')).toBeTruthy();
    expect(getByText('Error rate')).toBeTruthy();
    expect(getByText('85%')).toBeTruthy();
    expect(getByText('Requests')).toBeTruthy();
    expect(getByText('1,200')).toBeTruthy();
  });

  // A titled section becomes its own collapsible accordion panel; the toggle
  // mechanics are Chakra's. We test the wiring: a trigger carrying the title,
  // expanded by default, and the field content present.
  it('renders a titled section as an accordion panel, open by default', () => {
    const { getByRole, getByText } = renderKv({
      accordion: true,
      sections: [{ columns: [{ label: 'Service', empty: false, block: false, tracks: 1 }] }],
      children: { titles: { 0: 'Identity' }, values: [<span key="0">checkout</span>] },
    });

    const header = getByRole('button', { name: /Identity/ });
    expect(header.getAttribute('aria-expanded')).toBe('true');
    expect(getByText('Service')).toBeTruthy();
    expect(getByText('checkout')).toBeTruthy();
  });

  it('an untitled section has no accordion header and stays open', () => {
    const { queryByRole, getByText } = renderKv({
      sections: [{ columns: [{ label: 'Bare', empty: false, block: false, tracks: 1 }] }],
      children: { values: [<span key="0">value</span>] },
    });

    expect(queryByRole('button')).toBeNull();
    expect(getByText('value')).toBeTruthy();
  });

  // A mix of titled and untitled sections isn't an accordion (not every section
  // has a header), but a titled section must still keep its static header.
  it('keeps a titled section’s header in a mixed record', () => {
    const { getByText, queryByRole } = renderKv({
      sections: [
        { columns: [{ label: 'A', empty: false, block: false, tracks: 1 }] },
        { columns: [{ label: 'B', empty: false, block: false, tracks: 1 }] },
      ],
      children: {
        titles: { 0: 'Grouped' },
        values: [<span key="0">a</span>, <span key="1">b</span>],
      },
    });

    expect(queryByRole('button')).toBeNull();
    expect(getByText('Grouped')).toBeTruthy();
    expect(getByText('a')).toBeTruthy();
    expect(getByText('b')).toBeTruthy();
  });

  // Row direction keeps the same labels and values in a horizontal strip. The
  // content wiring is what we assert; wrapping between pairs is CSS.
  it('renders labels and values in row direction', () => {
    const { getByText } = renderKv({
      direction: 'row',
      sections: [
        {
          columns: [
            { label: 'Cost', empty: false, block: false, tracks: 1 },
            { label: 'Tokens', empty: false, block: false, tracks: 1 },
          ],
        },
      ],
      children: { values: [<span key="0">$1.20</span>, <span key="1">34K</span>] },
    });

    expect(getByText('Cost')).toBeTruthy();
    expect(getByText('$1.20')).toBeTruthy();
    expect(getByText('Tokens')).toBeTruthy();
    expect(getByText('34K')).toBeTruthy();
  });

  it('subdues an em-dash value passed for an empty field', () => {
    const { getByText } = renderKv({
      sections: [{ columns: [{ label: 'Trace', empty: true, block: false, tracks: 1 }] }],
      children: { values: [<span key="0">—</span>] },
    });

    expect(getByText('—').parentElement?.getAttribute('data-empty')).toBe('true');
  });

  it('gives a block value the width of its cell', () => {
    const { getByText } = renderKv({
      sections: [
        {
          columns: [
            { label: 'Disk', empty: false, block: true, tracks: 1 },
            { label: 'Host', empty: false, block: false, tracks: 1 },
          ],
        },
      ],
      children: { values: [<span key="0">bar</span>, <span key="1">web-1</span>] },
    });

    const display = (text: string) =>
      getComputedStyle(getByText(text).parentElement as HTMLElement).display;
    expect({ block: display('bar'), scalar: display('web-1') }).toEqual({
      block: 'flex',
      scalar: 'block',
    });
  });

  it('gives the rows of a section with progress values one shared set of columns', () => {
    const { container, getByText } = renderKv({
      sections: [
        {
          columns: [
            { label: '5xx', empty: false, block: true, tracks: 3 },
            { label: 'Aborted by the caller', empty: false, block: true, tracks: 3 },
            { label: 'Host', empty: false, block: false, tracks: 1 },
          ],
        },
      ],
      children: {
        values: [<span key="0">a</span>, <span key="1">b</span>, <span key="2">web-1</span>],
      },
    });

    const grid = getByText('5xx').parentElement!.parentElement!;
    expect(/grid-template-columns:([^;}]*)/.exec(stylesFor(grid))?.[1]).toBe(
      'minmax(0, max-content) minmax(0, max-content) minmax(1.5rem, 2fr) minmax(0, max-content)',
    );
    expect(
      /grid-template-columns:([^;}]*)/.exec(stylesFor(getByText('5xx').parentElement!))?.[1],
    ).toBe('subgrid');
    expect(container.querySelectorAll('[data-empty]')).toHaveLength(0);
  });

  it('renders an unlabeled field value with no label', () => {
    const { getByText } = renderKv({
      sections: [{ columns: [{ label: null, empty: false, block: false, tracks: 1 }] }],
      children: { values: [<span key="0">bare-value</span>] },
    });

    expect(getByText('bare-value')).toBeTruthy();
  });

  it('renders the empty state it was handed when there are no sections', () => {
    const { getByText } = renderKv({
      sections: [],
      children: {
        values: [],
        empty: (
          <a href="/docs" key="cta">
            Setup docs
          </a>
        ),
      },
    });

    expect(getByText('Setup docs')).toBeTruthy();
  });
});
