import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  RENDER_PAGE_OVERRIDE_PROPERTY,
  RENDER_PAGE_OVERRIDE_SETTER_PROPERTY,
} from '../../../shared/render/render_state.ts';
import {
  installPageOverrideSetter,
  readInjectedPageOverride,
  type PageOverrideSetter,
} from './page_override_bridge.ts';

const globals = globalThis as typeof globalThis & Record<string, unknown>;

beforeEach(() => {
  Reflect.deleteProperty(globals, RENDER_PAGE_OVERRIDE_PROPERTY);
  Reflect.deleteProperty(globals, RENDER_PAGE_OVERRIDE_SETTER_PROPERTY);
});

describe('page override bridge', () => {
  it('distinguishes an absent injection from an explicit cleared override', () => {
    expect(readInjectedPageOverride()).toEqual({ supplied: false, encoded: undefined });

    globals[RENDER_PAGE_OVERRIDE_PROPERTY] = null;
    expect(readInjectedPageOverride()).toEqual({ supplied: true, encoded: undefined });
  });

  it('reads the encoded override installed before the document loaded', () => {
    globals[RENDER_PAGE_OVERRIDE_PROPERTY] = 'encoded-block';

    expect(readInjectedPageOverride()).toEqual({ supplied: true, encoded: 'encoded-block' });
  });

  it('installs and removes the live setter', () => {
    const setter = vi.fn<PageOverrideSetter>();
    const uninstall = installPageOverrideSetter(setter);

    (globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY] as PageOverrideSetter)('next-block');
    expect(setter).toHaveBeenCalledWith('next-block');

    uninstall();
    expect(globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY]).toBeUndefined();
  });

  it('does not remove a setter installed by a newer render surface', () => {
    const uninstall = installPageOverrideSetter(vi.fn());
    const newer = vi.fn();
    globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY] = newer;

    uninstall();
    expect(globals[RENDER_PAGE_OVERRIDE_SETTER_PROPERTY]).toBe(newer);
  });
});
