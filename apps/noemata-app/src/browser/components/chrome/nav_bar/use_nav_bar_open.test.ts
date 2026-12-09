// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { localStorageStore } from '@noemata/frames/shared/blocks/runtime/state/local_storage_store.ts';
import { useNavBarOpen } from './use_nav_bar_open.ts';

const location = vi.hoisted(() => ({ pathname: '/@frames/services' }));
const breakpoint = vi.hoisted(() => ({ wideEnough: true }));

vi.mock('@chakra-ui/react', () => ({
  useBreakpointValue: () => breakpoint.wideEnough,
}));

vi.mock('@tanstack/react-router', () => ({
  useLocation: ({ select }: { select: (value: { pathname: string }) => boolean }) =>
    select(location),
}));

beforeEach(() => {
  localStorage.clear();
  localStorageStore.clearCache();
  location.pathname = '/@frames/services';
  breakpoint.wideEnough = true;
});

describe('useNavBarOpen', () => {
  it('starts collapsed off the home page', () => {
    const { result } = renderHook(() => useNavBarOpen());

    expect(result.current.isOpen).toBe(false);
  });

  it('persists open/close across hook instances', async () => {
    const { result } = renderHook(() => useNavBarOpen());

    act(() => {
      result.current.open();
    });

    expect(result.current.isOpen).toBe(true);
    await waitFor(() => {
      expect(JSON.parse(localStorage.getItem('noemata:nav-bar:state')!)).toEqual({ isOpen: true });
    });

    const { result: other } = renderHook(() => useNavBarOpen());
    expect(other.current.isOpen).toBe(true);

    act(() => {
      other.current.close();
    });
    expect(other.current.isOpen).toBe(false);
  });

  it('auto-expands on arrival at the home page on a wide viewport', async () => {
    location.pathname = '/';
    const { result } = renderHook(() => useNavBarOpen());

    await waitFor(() => {
      expect(result.current.isOpen).toBe(true);
    });
  });

  it('stays collapsed on home below the auto-expand breakpoint', () => {
    location.pathname = '/';
    breakpoint.wideEnough = false;

    const { result } = renderHook(() => useNavBarOpen());

    expect(result.current.isOpen).toBe(false);
    expect(localStorage.getItem('noemata:nav-bar:state')).toBeNull();
  });

  it('expands when home grows past the breakpoint', async () => {
    location.pathname = '/';
    breakpoint.wideEnough = false;
    const { result, rerender } = renderHook(() => useNavBarOpen());

    breakpoint.wideEnough = true;
    rerender();

    await waitFor(() => {
      expect(result.current.isOpen).toBe(true);
    });
  });

  it('does not immediately reopen a manual close while still on home', async () => {
    location.pathname = '/';
    const { result } = renderHook(() => useNavBarOpen());

    await waitFor(() => {
      expect(result.current.isOpen).toBe(true);
    });

    act(() => {
      result.current.close();
    });

    expect(result.current.isOpen).toBe(false);
  });
});
